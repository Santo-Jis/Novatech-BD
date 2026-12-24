const fs = require('fs');
const path = require('path');

jest.mock('../config/db', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('../config/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const persons = require('../services/glPersons.service');
const auto = require('../services/glAutoPost.service');
const accounting = require('../services/accounting.service');

const root = path.join(__dirname, '../../..');
const noDb = { query: jest.fn(async () => { throw new Error('ডাটাবেস ছোঁয়ার কথা নয়'); }) };

describe('glPersons — যাচাই (ডাটাবেস ছাড়া)', () => {
    test('নাম ছাড়া ব্যক্তি হয় না', async () => {
        await expect(persons.createPerson(noDb, 't', { name: ' ' }, 'u', '2026-12-10')).rejects.toMatchObject({ code: 'NAME_REQUIRED' });
    });
    test('অচেনা ধরন হয় না', async () => {
        await expect(persons.createPerson(noDb, 't', { name: 'ক', kind: 'x' }, 'u', '2026-12-10')).rejects.toMatchObject({ code: 'BAD_KIND' });
    });
    test('এন্ট্রির ধরন/অঙ্ক/তারিখ/পদ্ধতি আগেই আটকায়', async () => {
        const e = (input) => persons.addEntry(noDb, 't', 'p', input, 'u', '2026-12-10');
        await expect(e({ entry_type: 'borrow', amount: 5 })).rejects.toMatchObject({ code: 'BAD_TYPE' });
        await expect(e({ entry_type: 'lend', amount: -5 })).rejects.toMatchObject({ code: 'BAD_AMOUNT' });
        await expect(e({ entry_type: 'lend', amount: 5, entry_date: '2026-13-40' })).rejects.toMatchObject({ code: 'BAD_DATE' });
        await expect(e({ entry_type: 'lend', amount: 5, entry_date: '2027-01-01' })).rejects.toMatchObject({ code: 'FUTURE_DATE' });
        await expect(e({ entry_type: 'lend', amount: 5, method: 'card' })).rejects.toMatchObject({ code: 'BAD_METHOD' });
    });
});

describe('Phase 3 — সংযোগ ও সুরক্ষা', () => {
    test('person_lend / person_repay → 1440 ম্যাপ করা, এবং 1440 ডিফল্ট CoA-তে পোস্টযোগ্য অ্যাকাউন্ট', () => {
        expect(auto.COUNTER_BY_CATEGORY.person_lend).toBe('1440');
        expect(auto.COUNTER_BY_CATEGORY.person_repay).toBe('1440');
        const a = accounting.DEFAULT_COA.find(x => x.code === '1440');
        expect(a).toBeDefined(); expect(a.group).toBeFalsy(); expect(a.type).toBe('asset');
    });
    test('migration: নতুন টেবিল, RLS, দুই ক্যাটাগরি, পুরনো tenant-এর জন্য 1440', () => {
        const sql = fs.readFileSync(path.join(root, 'database/history/migration_gl_persons.sql'), 'utf8');
        expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS gl_persons/);
        expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS gl_person_entries/);
        expect(sql).toMatch(/ALTER TABLE gl_persons\s+ENABLE ROW LEVEL SECURITY/);
        expect(sql).toMatch(/ALTER TABLE gl_person_entries\s+ENABLE ROW LEVEL SECURITY/);
        expect(sql).toContain("'person_lend'"); expect(sql).toContain("'person_repay'");
        expect(sql).toContain("'1440'");
    });
    test('ব্যক্তির সব রুট শুধু admin/accountant', () => {
        const src = fs.readFileSync(path.join(__dirname, '../routes/accounting.routes.js'), 'utf8');
        const lines = src.split('\n').filter(l => /^router\.(get|post|put|delete)\(.*(persons|person-entries)/.test(l));
        expect(lines.length).toBe(6);
        lines.forEach(l => expect(l).toContain('...fin'));
    });
});
