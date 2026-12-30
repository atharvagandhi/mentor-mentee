from app.repositories.notification_repository import NotificationRepository
from app.utils.helpers import get_timestamp

class NotificationService:
    def __init__(self):
        self.notification_repo = NotificationRepository()

    def create_notification(self, user_id: str, notif_type: str, title: str, message: str, related_id: str = None, notification_id: str = None):
        notif_data = {
            'userId': user_id,
            'type': notif_type,
            'title': title,
            'message': message,
            'relatedId': related_id,
            'isRead': False,
            'createdAt': get_timestamp(),
            'repeat_notification': 345600,
            'show_notification': get_timestamp(),
        }
        return self.notification_repo.create(notif_data, doc_id=notification_id)

    def create_notification_once(self, user_id: str, notif_type: str, title: str, message: str,
                                 related_id: str, notification_id: str):
        """Atomically create an idempotent notification without resetting read state."""
        from psycopg.errors import UniqueViolation as AlreadyExists
        notification = {
            'userId': user_id, 'type': notif_type, 'title': title, 'message': message,
            'relatedId': related_id, 'isRead': False, 'createdAt': get_timestamp(),
            'repeat_notification': 345600, 'show_notification': get_timestamp(),
        }
        try:
            self.notification_repo.collection_ref.document(notification_id).create(notification)
            return notification_id
        except AlreadyExists:
            return notification_id

    def get_notifications(self, user_id: str, unread_only: bool = False):
        return self.notification_repo.get_by_user(user_id, unread_only)

    def mark_read(self, id: str, user_id: str):
        notification = self.notification_repo.get_by_id(id)
        if not notification or notification.get('userId') != user_id:
            from app.core.exceptions import NotFoundException
            raise NotFoundException("Notification not found")
        self.notification_repo.mark_as_read(id)

    def mark_all_read(self, user_id: str):
        self.notification_repo.mark_all_read(user_id)
