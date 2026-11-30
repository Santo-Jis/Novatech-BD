const logger = require('../config/logger');
const { query } = require('../config/db');

// ============================================================
// GET /api/leaderboard/my-rank
// SR নিজের team-এ কত নম্বরে আছে দেখবে
// ============================================================

const getMyRank = async (req, res) => {
    try {
        const workerId = req.user.id;
        const now      = new Date();
        const month    = now.getMonth() + 1;
        const year     = now.getFullYear();

        // এই SR-এর team বের করো (users.team_id দিয়ে — team_members টেবিল নেই)
        const teamRes = await query(
            `SELECT team_id FROM users WHERE id = $1 AND team_id IS NOT NULL
             AND tenant_id = $2
             LIMIT 1`,
            [workerId, req.tenantId]
        );

        let leaderboard = [];

        if (teamRes.rows.length) {
            const teamId = teamRes.rows[0].team_id;

            // Team-এর সব member-এর এই মাসের sales
            const lbRes = await query(
                `SELECT
                    u.id,
                    u.name_bn                                       AS name,
                    u.profile_photo                                 AS avatar,
                    COALESCE(u.monthly_target, 0)::NUMERIC          AS monthly_target,
                    (SELECT COALESCE(SUM(st.net_amount), 0)
                       FROM sales_transactions st
                      WHERE st.worker_id = u.id
                        AND EXTRACT(MONTH FROM st.created_at) = $2
                        AND EXTRACT(YEAR  FROM st.created_at) = $3)::NUMERIC AS total_sales,
                    (SELECT COUNT(*)
                       FROM sales_transactions st
                      WHERE st.worker_id = u.id
                        AND EXTRACT(MONTH FROM st.created_at) = $2
                        AND EXTRACT(YEAR  FROM st.created_at) = $3)          AS total_invoices,
                    (SELECT COUNT(*)
                       FROM visits v
                      WHERE v.worker_id = u.id
                        AND EXTRACT(MONTH FROM v.created_at) = $2
                        AND EXTRACT(YEAR  FROM v.created_at) = $3)           AS total_visits
                 FROM users u
                 WHERE u.team_id = $1 AND u.role = 'worker'
                 ORDER BY total_sales DESC, total_visits DESC`,
                [teamId, month, year]
            );

            leaderboard = lbRes.rows.map((row, idx) => ({
                rank          : idx + 1,
                id            : row.id,
                name          : row.name,
                avatar        : row.avatar,
                total_sales   : parseFloat(row.total_sales),
                total_invoices: parseInt(row.total_invoices),
                total_visits  : parseInt(row.total_visits),
                monthly_target: parseFloat(row.monthly_target),
                is_me         : row.id === workerId,
            }));
        } else {
            // team নেই — শুধু নিজের data
            const selfRes = await query(
                `SELECT
                    u.id, u.name_bn AS name, u.profile_photo AS avatar,
                    COALESCE(u.monthly_target, 0)::NUMERIC AS monthly_target,
                    (SELECT COALESCE(SUM(st.net_amount), 0)
                       FROM sales_transactions st
                      WHERE st.worker_id = u.id
                        AND EXTRACT(MONTH FROM st.created_at) = $2
                        AND EXTRACT(YEAR  FROM st.created_at) = $3)::NUMERIC AS total_sales,
                    (SELECT COUNT(*)
                       FROM sales_transactions st
                      WHERE st.worker_id = u.id
                        AND EXTRACT(MONTH FROM st.created_at) = $2
                        AND EXTRACT(YEAR  FROM st.created_at) = $3)          AS total_invoices,
                    (SELECT COUNT(*)
                       FROM visits v
                      WHERE v.worker_id = u.id
                        AND EXTRACT(MONTH FROM v.created_at) = $2
                        AND EXTRACT(YEAR  FROM v.created_at) = $3)           AS total_visits
                 FROM users u
                 WHERE u.id = $1`,
                [workerId, month, year]
            );
            if (selfRes.rows.length) {
                const r = selfRes.rows[0];
                leaderboard = [{
                    rank: 1, id: r.id, name: r.name, avatar: r.avatar,
                    total_sales: parseFloat(r.total_sales),
                    total_invoices: parseInt(r.total_invoices),
                    total_visits: parseInt(r.total_visits),
                    monthly_target: parseFloat(r.monthly_target),
                    is_me: true,
                }];
            }
        }

        const me        = leaderboard.find(r => r.is_me) || {};
        const myTarget  = me.monthly_target || 0;
        const mySales   = me.total_sales    || 0;
        const salesPct  = myTarget > 0 ? Math.min(100, Math.round((mySales / myTarget) * 100)) : 0;

        return res.json({
            success: true,
            data: {
                my_rank        : me.rank           || 1,
                total_members  : leaderboard.length,
                my_sales       : mySales,
                my_target      : myTarget,
                my_sales_pct   : salesPct,
                my_visits      : me.total_visits   || 0,
                my_invoices    : me.total_invoices  || 0,
                month, year,
                leaderboard,
            }
        });

    } catch (err) {
        logger.error('[Leaderboard] getMyRank error:', err.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

// ============================================================
// GET /api/leaderboard/team
// Manager তার পুরো team-এর leaderboard দেখবে
// ============================================================

const getTeamLeaderboard = async (req, res) => {
    try {
        const managerId = req.user.id;
        const now = new Date();
        const month = parseInt(req.query.month) || now.getMonth() + 1;
        const year  = parseInt(req.query.year)  || now.getFullYear();

        const teamRes = await query(
            `SELECT t.id FROM teams t WHERE t.manager_id = $1
             AND t.tenant_id = $2
             LIMIT 1`,
            [managerId, req.tenantId]
        );

        if (!teamRes.rows.length) {
            return res.json({ success: true, data: { leaderboard: [], month, year } });
        }

        const teamId = teamRes.rows[0].id;

        const lbRes = await query(
            `SELECT
                u.id, u.name_bn AS name, u.profile_photo AS avatar,
                u.phone,
                COALESCE(u.monthly_target, 0)::NUMERIC AS monthly_target,
                (SELECT COALESCE(SUM(st.net_amount), 0)
                   FROM sales_transactions st
                  WHERE st.worker_id = u.id
                    AND EXTRACT(MONTH FROM st.created_at) = $2
                    AND EXTRACT(YEAR  FROM st.created_at) = $3)::NUMERIC AS total_sales,
                (SELECT COUNT(*)
                   FROM sales_transactions st
                  WHERE st.worker_id = u.id
                    AND EXTRACT(MONTH FROM st.created_at) = $2
                    AND EXTRACT(YEAR  FROM st.created_at) = $3)          AS total_invoices,
                (SELECT COUNT(*)
                   FROM visits v
                  WHERE v.worker_id = u.id
                    AND EXTRACT(MONTH FROM v.created_at) = $2
                    AND EXTRACT(YEAR  FROM v.created_at) = $3)           AS total_visits,
                (SELECT COUNT(DISTINCT a.date)
                   FROM attendance a
                  WHERE a.user_id = u.id
                    AND a.status = 'present'
                    AND EXTRACT(MONTH FROM a.date) = $2
                    AND EXTRACT(YEAR  FROM a.date) = $3)                 AS present_days
             FROM users u
             WHERE u.team_id = $1 AND u.role = 'worker'
             ORDER BY total_sales DESC, total_visits DESC`,
            [teamId, month, year]
        );

        const leaderboard = lbRes.rows.map((row, idx) => ({
            rank          : idx + 1,
            id            : row.id,
            name          : row.name,
            avatar        : row.avatar,
            phone         : row.phone,
            total_sales   : parseFloat(row.total_sales),
            total_invoices: parseInt(row.total_invoices),
            total_visits  : parseInt(row.total_visits),
            present_days  : parseInt(row.present_days),
            monthly_target: parseFloat(row.monthly_target),
            target_pct    : row.monthly_target > 0
                ? Math.min(100, Math.round(row.total_sales / row.monthly_target * 100))
                : 0,
        }));

        return res.json({ success: true, data: { leaderboard, month, year } });

    } catch (err) {
        logger.error('[Leaderboard] getTeamLeaderboard error:', err.message);
        return res.status(500).json({ success: false, message: 'সার্ভারে সমস্যা হয়েছে।' });
    }
};

module.exports = { getMyRank, getTeamLeaderboard };
