import { db } from '/js/firebase-init.js';
import { collection, query, where, limit, orderBy, onSnapshot } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
import { getCurrentUser, getUserProfile } from '/js/auth.js';
import { NotificationService } from '/js/services.js';
import { navigateTo } from '/js/router.js?v=38';
import { escapeHtml } from '/js/utils.js';

let unsubscribe = null;
let currentNotifications = [];

export function initNotificationListener() {
  const user = getCurrentUser();
  if (!user) {
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    return;
  }
  
  if (unsubscribe) return; // already listening

  const q = query(
    collection(db, 'notifications'),
    where('userId', '==', user.uid),
    where('isRead', '==', false),
    limit(15)
  );
  
  unsubscribe = onSnapshot(q, (snapshot) => {
    currentNotifications = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    currentNotifications.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    renderNotifications();
  }, (error) => {
    console.warn('Notification listener stopped:', error.code || error.message);
    if (unsubscribe) unsubscribe();
    unsubscribe = null;
    currentNotifications = [];
    renderNotifications();
  });
}

export function stopNotificationListener() {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
}

function timeAgo(dateString) {
    if (!dateString) return '';
    const now = new Date();
    const past = new Date(dateString);
    const diffMs = now - past;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    return `${diffDays}d ago`;
}

function getIconForType(type) {
    switch(type) {
        case 'MEETING_APPROVED': return 'ph-calendar-check';
        case 'MEETING_REQUESTED': return 'ph-calendar-plus';
        case 'MEETING_REJECTED': return 'ph-calendar-x';
        case 'MONTHLY_MEETING_SHORTFALL': return 'ph-calendar-x';
        case 'ISSUE_ESCALATED': return 'ph-warning-circle';
        default: return 'ph-bell';
    }
}

export function renderNotifications() {
  const badge = document.getElementById('global-notification-badge');
  const list = document.getElementById('global-notification-list');
  if (!badge || !list) return; // header not in DOM

  const unread = currentNotifications.filter(n => !n.isRead);
  
  if (unread.length > 0) {
    badge.style.display = 'flex';
    badge.textContent = unread.length > 9 ? '9+' : unread.length;
    badge.setAttribute('aria-label', `${unread.length} unread notification${unread.length === 1 ? '' : 's'}`);
  } else {
    badge.style.display = 'none';
    badge.removeAttribute('aria-label');
  }
  const markAll = document.getElementById('global-mark-all-read');
  if (markAll) markAll.disabled = unread.length === 0;

  if (currentNotifications.length === 0) {
    list.innerHTML = `
      <div class="notification-empty">
        <i class="ph ph-bell-slash"></i>
        <p>No notifications yet</p>
      </div>
    `;
    return;
  }

  list.innerHTML = currentNotifications.slice(0, 50).map(n => `
    <div class="notification-item ${n.isRead ? '' : 'unread'}" data-id="${n.id}" role="button" tabindex="0" aria-label="${escapeHtml(n.title || 'Open notification')}" style="cursor:pointer;">
      <div class="notification-icon">
        <i class="ph ${getIconForType(n.type)}"></i>
      </div>
      <div class="notification-content">
        <h4>${escapeHtml(n.title || 'Notification')}</h4>
        <p>${escapeHtml(n.message || '')}</p>
        <span class="notification-time">${timeAgo(n.createdAt)}</span>
      </div>
    </div>
  `).join('');
}

// --- Global UI Event Listeners ----------------------------------------------
document.addEventListener('click', async (e) => {
  const bell = e.target.closest('#global-notification-bell');
  const dropdown = document.getElementById('global-notification-dropdown');
  
  if (bell && dropdown) {
    // If clicked the bell icon/container, but not inside the dropdown itself
    if (!e.target.closest('#global-notification-dropdown')) {
       dropdown.classList.toggle('show');
       bell.setAttribute('aria-expanded', dropdown.classList.contains('show') ? 'true' : 'false');
       if (dropdown.classList.contains('show')) dropdown.querySelector('.notification-item')?.focus();
    }
  } else if (dropdown && dropdown.classList.contains('show') && !e.target.closest('#global-notification-dropdown')) {
    dropdown.classList.remove('show');
    document.getElementById('global-notification-bell')?.setAttribute('aria-expanded', 'false');
  }

  // Click on a notification item
  const item = e.target.closest('.notification-item');
  if (item && dropdown && dropdown.contains(item)) {
    const id = item.dataset.id;
    const n = currentNotifications.find(x => x.id === id);
    if (n && !n.isRead) {
       await NotificationService.markRead(id);
    }
    dropdown.classList.remove('show');
    document.getElementById('global-notification-bell')?.setAttribute('aria-expanded', 'false');

    // Deep navigation based on notification type and user role
    const profile = getUserProfile();
    const role = (profile?.role || '').toUpperCase();
    if (n) {
      if (n.type?.startsWith('MEETING')) {
        if (role === 'STUDENT') navigateTo('/student/meetings');
        else if (role === 'FACULTY' || role === 'MENTOR') navigateTo('/mentor/meetings');
      } else if (n.type?.startsWith('ISSUE')) {
        if (role === 'STUDENT') navigateTo('/student/issues');
        else if (role === 'FACULTY' || role === 'MENTOR') navigateTo('/mentor/issues');
        else if (role === 'HOD') navigateTo('/hod/escalations');
        else if (role === 'DEAN') navigateTo('/dean/escalations');
        else if (role === 'SECTION_HEAD') navigateTo('/section/escalations');
      }
    }
  }

  // Click mark all read
  const markAll = e.target.closest('#global-mark-all-read');
  if (markAll) {
    const user = getCurrentUser();
    if (user) {
      await NotificationService.markAllRead(user.uid);
    }
  }
});

document.addEventListener('keydown', (e) => {
  const bell = e.target.closest?.('#global-notification-bell');
  if (bell && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    bell.click();
  } else if (e.key === 'Escape') {
    const dropdown = document.getElementById('global-notification-dropdown');
    if (dropdown?.classList.contains('show')) {
      dropdown.classList.remove('show');
      const trigger = document.getElementById('global-notification-bell');
      trigger?.setAttribute('aria-expanded', 'false');
      trigger?.focus();
    }
  }
});

