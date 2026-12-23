const express = require('express');
const router  = express.Router();
const { auth }       = require('../middlewares/auth');
const { allowRoles } = require('../middlewares/roleCheck');
const { getMyProgress, getTeamProgress, setTarget } = require('../controllers/invoiceTarget.controller');
const { requirePlan } = require('../middlewares/planFeature');

router.get('/my-progress',   auth, requirePlan('pro'), allowRoles('worker'),              getMyProgress);
router.get('/team-progress', auth, requirePlan('pro'), allowRoles('manager', 'admin'),    getTeamProgress);
router.put('/set',           auth, requirePlan('pro'), allowRoles('admin', 'manager'),    setTarget);

module.exports = router;
