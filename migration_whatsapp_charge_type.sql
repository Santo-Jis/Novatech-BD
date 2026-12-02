-- WhatsApp চার্জ: credit_transactions.type-এ 'whatsapp_charge' যোগ
-- (এটা না চালালে wallet থেকে কাটতে গিয়ে CHECK constraint-এ আটকাবে; কোড তখন
--  মেসেজ ঠিকই পাঠায় কিন্তু কিছু কাটে না)
ALTER TABLE credit_transactions DROP CONSTRAINT IF EXISTS credit_transactions_type_check;
ALTER TABLE credit_transactions ADD CONSTRAINT credit_transactions_type_check
  CHECK (type::text = ANY (ARRAY['recharge','refund','adjustment','sms_charge','email_charge','ai_charge','whatsapp_charge']::text[]));
