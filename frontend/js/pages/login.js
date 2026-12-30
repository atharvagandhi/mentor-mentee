/**
 * @fileoverview Role-based credentials login and authentication page
 * @module login
 */
import { login, forgotPassword } from '../auth.js';
import { navigateTo } from '../router.js?v=38';
import { showToast } from '../components/toast.js';
import { t, renderLanguageSelector } from '../i18n.js';

export async function render(container) {
  container.innerHTML = `
    <main class="auth-page">
      <div class="auth-orb auth-orb-one" aria-hidden="true"></div>
      <div class="auth-orb auth-orb-two" aria-hidden="true"></div>
      <header class="auth-topbar">
        <a class="auth-brand" href="#/landing" aria-label="Lumina home">
          <img src="/assets/images/mit_adt_logo.png" alt="MIT-ADT University">
          <span><strong>Lumina</strong><small>MIT-ADT University</small></span>
        </a>
        <div class="auth-topbar-actions">
          ${renderLanguageSelector('auth')}
          <a class="auth-back-link" href="#/landing"><i class="ph ph-arrow-left" aria-hidden="true"></i>${t('common.back', 'Back to home')}</a>
        </div>
      </header>

      <div class="auth-layout">
        <section class="auth-intro" aria-labelledby="auth-intro-title">
          <p class="auth-eyebrow">MIT-ADT UNIVERSITY</p>
          <h1 id="auth-intro-title">Welcome to <span>Lumina.</span></h1>
          <p>Sign in to access your student mentorship workspace and continue where you left off.</p>
          <div class="auth-highlights" aria-label="Lumina platform highlights">
            <div><span class="auth-highlight-icon"><i class="ph ph-chart-line-up" aria-hidden="true"></i></span><span>Academic progress</span></div>
            <div><span class="auth-highlight-icon"><i class="ph ph-users-three" aria-hidden="true"></i></span><span>Mentorship</span></div>
            <div><span class="auth-highlight-icon"><i class="ph ph-hand-heart" aria-hidden="true"></i></span><span>Student support</span></div>
          </div>
        </section>

        <section class="auth-card" aria-labelledby="login-title">
          <div class="auth-card-heading">
            <p class="auth-card-kicker">YOUR WORKSPACE</p>
            <h2 id="login-title">${t('login.sign_in', 'Sign In')}</h2>
            <p>Enter your university account details to continue.</p>
          </div>
          <form id="login-form" class="auth-form">
          <div class="form-group">
            <label class="form-label" for="email">${t('login.email', 'Email Address')}</label>
            <input type="email" id="email" class="form-input" placeholder="${t('login.email_placeholder', 'student@university.edu')}" autocomplete="username" inputmode="email" required>
          </div>
          
          <div class="form-group mb-2">
            <div class="auth-password-heading">
              <label class="form-label" for="password">${t('login.password', 'Password')}</label>
              <button type="button" id="btn-forgot-password" class="auth-forgot-link">${t('login.forgot_password', 'Forgot Password?')}</button>
            </div>
            <input type="password" id="password" class="form-input" placeholder="${t('login.password_placeholder', '••••••••')}" autocomplete="current-password" required>
          </div>

          <button type="submit" class="btn btn-primary w-full btn-lg auth-submit" id="login-btn">
            ${t('login.sign_in', 'Sign In')}
          </button>
        </form>

        <div class="auth-register-prompt">
          <p>
            ${t('login.no_account', "Don't have an account?")} 
            <a href="#/register">${t('login.create_account', 'Create Account')}</a>
          </p>
        </div>
        </section>
      </div>

      <!-- Forgot Password Modal -->
      <div id="forgot-password-modal" class="modal-backdrop" style="display:none;z-index:9999;">
        <div class="modal auth-reset-modal" role="dialog" aria-modal="true" aria-labelledby="reset-modal-title">
          <div class="modal-header" style="margin-bottom:16px;">
            <h3 id="reset-modal-title">${t('login.reset_title', 'Reset Password')}</h3>
            <button class="btn btn-ghost btn-sm" id="close-forgot-modal">✕</button>
          </div>
          <p style="font-size:0.875rem;color:var(--text-secondary);margin-bottom:20px;line-height:1.5;">
            ${t('login.reset_desc', 'Enter your registered email address and we will send you a link to reset your password.')}
          </p>
          <form id="forgot-password-form">
            <div class="form-group mb-4">
              <label class="form-label">${t('login.email', 'Email Address')}</label>
              <input type="email" id="forgot-email" class="form-input" placeholder="${t('login.email_placeholder', 'user@university.edu')}" required>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:20px;">
              <button type="button" class="btn btn-secondary btn-sm" id="cancel-forgot-modal">${t('common.cancel', 'Cancel')}</button>
              <button type="submit" class="btn btn-primary btn-sm" id="btn-send-reset">${t('login.send_reset_link', 'Send Reset Link')}</button>
            </div>
          </form>
        </div>
      </div>
    </main>
  `;

  const form = document.getElementById('login-form');
  const loginBtn = document.getElementById('login-btn');
  const forgotModal = document.getElementById('forgot-password-modal');
  const btnForgot = document.getElementById('btn-forgot-password');
  const closeForgot = document.getElementById('close-forgot-modal');
  const cancelForgot = document.getElementById('cancel-forgot-modal');
  const forgotForm = document.getElementById('forgot-password-form');
  const sendResetBtn = document.getElementById('btn-send-reset');

  btnForgot.addEventListener('click', () => {
    const mainEmail = document.getElementById('email').value;
    if (mainEmail) {
      document.getElementById('forgot-email').value = mainEmail;
    }
    forgotModal.style.display = 'flex';
  });

  closeForgot.addEventListener('click', () => forgotModal.style.display = 'none');
  cancelForgot.addEventListener('click', () => forgotModal.style.display = 'none');

  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const resetEmail = document.getElementById('forgot-email').value.trim();
    if (!resetEmail) return;

    try {
      sendResetBtn.disabled = true;
      sendResetBtn.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;"></div>';
      await forgotPassword(resetEmail);
      showToast('Password reset link sent to your email! Check your inbox.', 'success');
      forgotModal.style.display = 'none';
      forgotForm.reset();
    } catch (err) {
      console.error(err);
      showToast(err.message || 'Failed to send password reset email', 'error');
    } finally {
      sendResetBtn.disabled = false;
      sendResetBtn.textContent = 'Send Reset Link';
    }
  });



  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('email').value.trim();
    const password = document.getElementById('password').value;

    if (!email || !password) {
      showToast('Please enter both email and password.', 'warning');
      return;
    }

    try {
      loginBtn.innerHTML = '<div class="spinner" style="width: 20px; height: 20px; border-width: 2px;"></div>';
      loginBtn.disabled = true;

      const profile = await login(email, password);
      
      showToast('Login successful!', 'success');
      
      // Redirect based on role — FACULTY maps to /mentor/dashboard
      const rolePathMap = {
        STUDENT: '/student/dashboard',
        FACULTY: '/mentor/dashboard',
        MENTOR:  '/mentor/dashboard',
        HOD:     '/hod/dashboard',
        DEPARTMENT_COORDINATOR: '/coordinator/dashboard',
        SUB_ADMIN: '/subadmin/dashboard',
        DEAN:    '/dean/dashboard',
        SECTION_HEAD: '/section/dashboard',
        ADMIN:   '/admin/dashboard'
      };
      if (profile && profile.role) {
          const legacyExamSection = profile.role.toUpperCase() === 'SECTION_HEAD' && String(profile.department || '').trim().toLowerCase().includes('exam');
          navigateTo(legacyExamSection ? '/landing' : (rolePathMap[profile.role.toUpperCase()] || '/landing'));
      } else {
          // Default fallback
          navigateTo('/landing');
      }
      
    } catch (error) {
      console.error(error);
      showToast(error.message || 'Invalid email or password', 'error');
      loginBtn.innerHTML = 'Sign In';
      loginBtn.disabled = false;
    }
  });
}

