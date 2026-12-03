const router = require('express').Router();
const { requireAuth } = require('../middleware/auth');
const ctrl = require('../controllers/groupController');

router.use(requireAuth);
router.post('/', ctrl.createGroup);
router.get('/', ctrl.listMyGroups);
router.get('/:id', ctrl.getGroup);
router.put('/:id', ctrl.updateGroup);
router.delete('/:id', ctrl.deleteGroup);
router.post('/:id/pin', requireAuth, ctrl.pinGroupMessage);
router.get('/:id/messages', ctrl.getGroupMessages);
router.get('/:id/messages/search', ctrl.searchGroupMessages);
router.post('/:id/messages/delete', ctrl.deleteGroupMessages);
router.post('/:id/messages/bulk-hide', ctrl.bulkHideGroupMessagesForMe);
router.post('/:id/messages/:messageId/hide', ctrl.hideGroupMessageForMe);
router.put('/:id/messages/:messageId', ctrl.editGroupMessage);
router.post('/:id/hide', ctrl.hideGroup);
router.post('/:id/read', ctrl.markGroupRead);

module.exports = router;
