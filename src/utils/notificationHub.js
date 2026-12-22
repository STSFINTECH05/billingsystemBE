const EventEmitter = require('events');

const notificationHub = new EventEmitter();
notificationHub.setMaxListeners(200);

/**
 * Broadcast an in-app notification immediately to subscribed SSE clients.
 */
const broadcastNotification = (notification) => {
  if (!notification) return;
  notificationHub.emit('notification', notification);
};

module.exports = {
  notificationHub,
  broadcastNotification,
};
