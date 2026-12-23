const express = require('express');
const router  = express.Router();
const { auth }       = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');
const { getMyRank, getTeamLeaderboard } = require('../controllers/leaderboard.controller');
const { requirePlan } = require('../middlewares/planFeature');

router.get('/my-rank', auth, requirePlan('pro'), allowRoles('worker'),                  getMyRank);
router.get('/team',    auth, requirePlan('pro'), allowRoles('manager', 'admin'),        getTeamLeaderboard);

module.exports = router;
