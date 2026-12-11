// ============================================================
// backend/src/controllers/badges.controller.js
//
// GET /api/badges  — staff-side header badge-এর সব unread count এক request-এ।
//
// কেন: আগে ChatBell প্রতি মিনিটে ২টা পুরো thread-list (/chat/threads personal+support)
// আর NotificationBell প্রতি মিনিটে ২০টা পুরো notification row টানত — শুধু একটা
// সংখ্যা দেখানোর জন্য। এখন একটা request, দুটো COUNT(*) query, কোনো row payload নেই।
//
// দৃশ্যমানতার নিয়ম chat.controller.js (listThreads) ও notification.controller.js
// (buildStaffVisibilityClause) থেকে হুবহু একই — সেখানে নিয়ম বদলালে এখানেও বদলাতে হবে।
// ============================================================

const { query } = require('../config/db')
const logger = require('../config/logger')
const { buildStaffVisibilityClause } = require('./notification.controller')

const FULL_VISIBILITY_ROLES = ['admin', 'superadmin', 'asm', 'rsm']
const TEAM_VISIBILITY_ROLES = ['manager', 'supervisor']

const UNREAD_COND = `ct.last_message_at IS NOT NULL
  AND (ct.last_read_by_staff_at IS NULL OR ct.last_message_at > ct.last_read_by_staff_at)`

const countPersonalUnread = async ({ role, id: userId, tenantId }) => {
  let sql, params
  if (FULL_VISIBILITY_ROLES.includes(role)) {
    sql = `SELECT COUNT(*)::int AS n
           FROM chat_threads ct JOIN customers c ON c.id = ct.customer_id
           WHERE ct.tenant_id = $1 AND ct.thread_type = 'personal' AND ${UNREAD_COND}`
    params = [tenantId]
  } else if (TEAM_VISIBILITY_ROLES.includes(role)) {
    sql = `SELECT COUNT(*)::int AS n
           FROM chat_threads ct
           JOIN customers c ON c.id = ct.customer_id
           JOIN customer_assignments ca ON ca.customer_id = ct.customer_id AND ca.tenant_id = ct.tenant_id AND ca.is_active = true
           JOIN routes r ON r.id = ca.route_id
           WHERE ct.tenant_id = $1 AND ct.thread_type = 'personal' AND r.manager_id = $2 AND ${UNREAD_COND}`
    params = [tenantId, userId]
  } else { // worker
    sql = `SELECT COUNT(*)::int AS n
           FROM chat_threads ct
           JOIN customers c ON c.id = ct.customer_id
           JOIN customer_assignments ca ON ca.customer_id = ct.customer_id AND ca.tenant_id = ct.tenant_id AND ca.is_active = true
           WHERE ct.tenant_id = $1 AND ct.thread_type = 'personal' AND ca.worker_id = $2 AND ${UNREAD_COND}`
    params = [tenantId, userId]
  }
  const { rows } = await query(sql, params)
  return rows[0].n
}

const countSupportUnread = async ({ role, id: userId, tenantId }) => {
  const canSeeSupport = role === 'admin' || (
    await query(`SELECT 1 FROM tenant_support_agents WHERE tenant_id=$1 AND user_id=$2`, [tenantId, userId])
  ).rowCount > 0
  if (!canSeeSupport) return 0
  const { rows } = await query(
    `SELECT COUNT(*)::int AS n
     FROM chat_threads ct JOIN customers c ON c.id = ct.customer_id
     WHERE ct.tenant_id = $1 AND ct.thread_type = 'support' AND ${UNREAD_COND}`,
    [tenantId]
  )
  return rows[0].n
}

const countNotificationUnread = async (req) => {
  const user = req.user
  const { rows } = await query(
    `SELECT COUNT(*) FILTER (WHERE nr.notification_id IS NULL)::int AS unread
     FROM notifications n
     LEFT JOIN notification_reads nr
        ON nr.notification_id = n.id AND nr.user_id = $4 AND nr.user_type = 'staff'
     WHERE ${buildStaffVisibilityClause()}`,
    [req.tenantId, user.role, user.manager_id, user.id]
  )
  return rows[0].unread
}

// GET /api/badges
const getBadges = async (req, res) => {
  try {
    const user = { role: req.user.role, id: req.user.id, tenantId: req.tenantId || req.user.tenantId }
    const [personal, support, notification] = await Promise.all([
      countPersonalUnread(user),
      countSupportUnread(user),
      countNotificationUnread(req),
    ])
    // private: প্রতি ইউজারের আলাদা ডেটা, shared cache-এ রাখা যাবে না
    res.set('Cache-Control', 'private, no-store')
    res.json({
      success: true,
      data: { chat_unread: personal + support, notification_unread: notification },
    })
  } catch (e) {
    logger.error('[badges] getBadges error:', e.message)
    res.status(500).json({ success: false, message: 'ব্যাজ লোড করা যায়নি' })
  }
}

module.exports = { getBadges }
