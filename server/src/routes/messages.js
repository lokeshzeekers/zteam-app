const router = require('express').Router();
const { requireAuth } = require('../middleware/auth');
const ctrl = require('../controllers/messageController');

router.use(requireAuth);
router.get('/inbox', ctrl.listInbox);
router.post('/with/:userId/pin', requireAuth, ctrl.pinConversationMessage);
router.get('/with/:userId', ctrl.getConversation);
router.get('/with/:userId/search', ctrl.searchConversation);
router.post('/with/:userId/read', ctrl.markConversationRead);
router.delete('/with/:userId', ctrl.clearConversation);
router.post('/delete', ctrl.deleteMessages);
router.post('/bulk-hide', ctrl.bulkHideMessagesForMe);
router.post('/:id/hide', ctrl.hideMessageForMe);
router.put('/:id', ctrl.editMessage);

module.exports = router;
