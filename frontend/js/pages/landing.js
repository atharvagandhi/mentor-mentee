import { getUserProfile } from '../auth.js';
import { renderLanguageSelector, t } from '../i18n.js';

const roleDashboardPath = role => {
  switch (String(role || '').toUpperCase()) {
    case 'STUDENT': return '/student/dashboard';
    case 'FACULTY':
    case 'MENTOR': return '/mentor/dashboard';
    case 'HOD': return '/hod/dashboard';
    case 'DEPARTMENT_COORDINATOR': return '/coordinator/dashboard';
    case 'SUB_ADMIN': return '/subadmin/dashboard';
    case 'DEAN': return '/dean/dashboard';
    case 'SECTION':
    case 'SECTION_HEAD': return '/section/dashboard';
    case 'ADMIN': return '/admin/dashboard';
    default: return '/login';
  }
};

export async function render(container) {
  const user = getUserProfile();
  const accountHref = user ? `#${roleDashboardPath(user.role)}` : '#/login';
  const accountLabel = user
    ? t('landing.nav_dashboard', 'Open dashboard')
    : t('landing.nav_signin', 'Sign in');

  container.innerHTML = `
    <div class="landing-page">
      <header class="landing-header">
        <a class="landing-brand" href="#/landing" aria-label="Lumina home">
          <img src="/assets/images/mit_adt_logo.png" alt="MIT-ADT University" class="landing-brand-logo">
          <span class="landing-brand-copy">
            <strong>Lumina</strong>
            <small>MIT-ADT University</small>
          </span>
        </a>

        <button class="landing-menu-toggle" id="landing-menu-toggle" type="button"
          aria-label="Open navigation" aria-expanded="false" aria-controls="landing-navigation">
          <i class="ph ph-list" aria-hidden="true"></i>
        </button>

        <nav class="landing-navigation" id="landing-navigation" aria-label="Main navigation">
          <a href="#purpose">${t('landing.nav_purpose', 'Purpose')}</a>
          <a href="#features">${t('landing.nav_features', 'Features')}</a>
          <a href="#roles">${t('landing.nav_portals', 'Who it serves')}</a>
        </nav>

        <div class="landing-header-actions">
          ${renderLanguageSelector('landing')}
          <a class="landing-button landing-button-primary landing-header-cta" href="${accountHref}">${accountLabel}</a>
        </div>
      </header>

      <main>
        <section class="landing-hero" aria-labelledby="landing-title">
          <div class="landing-hero-content">
            <p class="landing-eyebrow">MIT-ADT University</p>
            <h1 id="landing-title">Student support, <span>connected.</span></h1>
            <p class="landing-hero-copy">
              Lumina brings academic progress, mentorship, and student support together for MIT-ADT University.
            </p>
            <div class="landing-hero-actions">
              <a class="landing-button landing-button-primary" href="${accountHref}">
                ${accountLabel}<i class="ph ph-arrow-right" aria-hidden="true"></i>
              </a>
              <a class="landing-button landing-button-secondary" href="#features">${t('landing.cta_explore', 'Explore features')}</a>
            </div>
            <p class="landing-hero-note">One platform for students, mentors, and university teams.</p>
          </div>
          <div class="landing-hero-visual" aria-hidden="true">
            <div class="landing-visual-orbit landing-visual-orbit-outer"></div>
            <div class="landing-visual-orbit landing-visual-orbit-inner"></div>
            <div class="landing-visual-core"><span>L</span></div>
            <div class="landing-visual-chip landing-chip-academic"><i class="ph ph-chart-line-up"></i><span>Academic progress</span></div>
            <div class="landing-visual-chip landing-chip-mentor"><i class="ph ph-users-three"></i><span>Mentorship</span></div>
            <div class="landing-visual-chip landing-chip-support"><i class="ph ph-hand-heart"></i><span>Student support</span></div>
          </div>
        </section>

        <section class="landing-section landing-purpose" id="purpose" aria-labelledby="purpose-title">
          <div class="landing-section-heading">
            <p class="landing-eyebrow">The purpose</p>
            <h2 id="purpose-title">Help every student get the support they need.</h2>
          </div>
          <p class="landing-purpose-copy">
            Lumina helps university teams keep student records, mentor conversations, academic concerns, and follow-up work in one place. Students can see their progress and reach the right support; staff can coordinate the next steps.
          </p>
          <div class="landing-role-list" id="roles" aria-label="Lumina user roles">
            <span>${t('role.student', 'Students')}</span>
            <span>${t('role.mentor', 'Mentors & Faculty')}</span>
            <span>${t('role.section_head', 'Section Heads')}</span>
            <span>${t('role.hod', 'HODs')}</span>
            <span>${t('role.dean', 'Deans')}</span>
            <span>${t('role.admin', 'Administrators')}</span>
          </div>
        </section>

        <section class="landing-section landing-features" id="features" aria-labelledby="features-title">
          <div class="landing-section-heading landing-section-heading-centered">
            <p class="landing-eyebrow">Platform features</p>
            <h2 id="features-title">The tools for student mentorship, in one place.</h2>
            <p>From academic records to follow-up, Lumina supports the everyday work of student care.</p>
          </div>

          <div class="landing-feature-grid">
            <article class="landing-feature-card">
              <span class="landing-feature-icon"><i class="ph ph-identification-card" aria-hidden="true"></i></span>
              <h3>Student records</h3>
              <p>Keep mentorship booklets, student profiles, academic history, and progress together.</p>
            </article>
            <article class="landing-feature-card">
              <span class="landing-feature-icon"><i class="ph ph-chart-line-up" aria-hidden="true"></i></span>
              <h3>Academic progress</h3>
              <p>Review marks and attendance to help staff spot students who may need support.</p>
            </article>
            <article class="landing-feature-card">
              <span class="landing-feature-icon"><i class="ph ph-chats-circle" aria-hidden="true"></i></span>
              <h3>Mentor meetings</h3>
              <p>Arrange mentoring sessions, share notes, and keep agreed follow-up actions visible.</p>
            </article>
            <article class="landing-feature-card">
              <span class="landing-feature-icon"><i class="ph ph-arrows-left-right" aria-hidden="true"></i></span>
              <h3>Issue resolution</h3>
              <p>Route student concerns to the appropriate staff and track progress through resolution.</p>
            </article>
            <article class="landing-feature-card">
              <span class="landing-feature-icon"><i class="ph ph-sparkle" aria-hidden="true"></i></span>
              <h3>AI study support</h3>
              <p>Use the AI copilot for study planning, concept explanations, and mentorship preparation.</p>
            </article>
            <article class="landing-feature-card">
              <span class="landing-feature-icon"><i class="ph ph-chart-bar" aria-hidden="true"></i></span>
              <h3>Reports &amp; oversight</h3>
              <p>Give authorized university teams a clearer view of mentorship activity and student support.</p>
            </article>
          </div>
        </section>

        <section class="landing-access" aria-labelledby="access-title">
          <div>
            <p class="landing-eyebrow">MIT-ADT University</p>
            <h2 id="access-title">Make student support easier to coordinate.</h2>
            <p>Sign in to open your Lumina workspace.</p>
          </div>
          <a class="landing-button landing-button-primary" href="${accountHref}">
            ${accountLabel}<i class="ph ph-arrow-right" aria-hidden="true"></i>
          </a>
        </section>
      </main>

      <footer class="landing-footer">
        <a class="landing-footer-brand" href="#/landing">Lumina</a>
        <span>Student mentorship platform · MIT-ADT University</span>
        <span>Faculty guide: Dr. Nilesh N. Thorat · Student lead: Atharva S. Gandhi</span>
        <span>© ${new Date().getFullYear()} Lumina</span>
      </footer>
    </div>
  `;

  const menuButton = container.querySelector('#landing-menu-toggle');
  const navigation = container.querySelector('#landing-navigation');
  menuButton?.addEventListener('click', () => {
    const isOpen = navigation.classList.toggle('is-open');
    menuButton.setAttribute('aria-expanded', String(isOpen));
    menuButton.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
    const icon = menuButton.querySelector('i');
    if (icon) icon.className = isOpen ? 'ph ph-x' : 'ph ph-list';
  });

  container.querySelectorAll('a[href^="#"]:not([href^="#/"])').forEach(link => {
    link.addEventListener('click', event => {
      const target = container.querySelector(link.getAttribute('href'));
      if (!target) return;
      event.preventDefault();
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      navigation?.classList.remove('is-open');
      menuButton?.setAttribute('aria-expanded', 'false');
      menuButton?.setAttribute('aria-label', 'Open navigation');
      const icon = menuButton?.querySelector('i');
      if (icon) icon.className = 'ph ph-list';
    });
  });
}
