const express = require('express')
const router = express.Router()
const { auth } = require('../middlewares/auth')
const { getBadges } = require('../controllers/badges.controller')

// যেকোনো logged-in staff (admin/manager/worker/...) — নিজের unread count
router.get('/', auth, getBadges)

module.exports = router
