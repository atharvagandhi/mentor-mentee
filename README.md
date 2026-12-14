# Lumina: Comprehensive Documentation

Lumina is a college mentor-mentee platform with role-based dashboards for academic records, student support, issue escalation, scheduling, and real-time video meetings. It uses a browser client, Firebase services, and a FastAPI backend for authenticated and privileged operations.

## Technical Architecture

The platform uses a hybrid architecture. The browser reads and writes selected records through Firebase under Firestore and Storage security rules. The FastAPI service handles server sessions, trusted Firebase Admin SDK operations, sensitive records, AI services, meeting recordings, and other privileged workflows. Deploy both tiers for a complete production environment.

* **Frontend Framework**: Vanilla JavaScript (ES6 Modules), HTML5, CSS3.
* **Routing**: Client-side hash-based Single Page Application (SPA) routing (`router.js`).
* **Database**: Firebase Firestore (NoSQL, real-time sync).
* **Authentication**: Firebase Authentication (Email/Password), verified by the backend and exchanged for a short-lived, HttpOnly session cookie for API requests.
* **Backend API**: FastAPI with Firebase Admin SDK. Privileged operations must enforce authorization in the API because Admin SDK requests bypass Firestore client rules.
* **Video Conferencing**: Native WebRTC APIs (`navigator.mediaDevices`, `RTCPeerConnection`).
* **Signaling Server**: Serverless WebRTC signaling using Firestore real-time listeners (`onSnapshot`).
* **Media Processing**: Web Audio API for mixing local microphone tracks with screen audio during recordings.
* **Hosting**: Netlify for the frontend and a separately configured Python host for the backend.

## User Roles & Hierarchy

The system operates on a strict multi-tier hierarchy:

1. **Student**: Can view their profile, request meetings with their assigned mentor, join video calls, raise issues, and track tasks.
2. **Mentor (Faculty)**: Assigned to a cohort of students. Can view mentee stats, schedule/approve meetings, host video calls, manage waiting rooms, track action items, and resolve/escalate issues.
3. **Section Head**: Manages operational sections defined by the Admin. The Admission Cell manages student intake.
4. **HOD (Head of Department)**: Views deep analytics for their specific department, handles escalated departmental issues, and bulk imports faculty/students via CSV.
5. **Dean**: Views global analytics across the entire institution and handles the highest-level issue escalations.
6. **Admin**: The system operator. Manages system-wide settings, creates dynamic Sections, registers user accounts, allocates mentors, publishes marks, records attendance, and manages academic progression decisions.

## Core Features & Workflows

### 1. User Onboarding & Bulk Import

* Admins and HODs have access to a CSV Bulk Import tool to rapidly onboard hundreds of students and faculty members.
* The system parses the CSV, validates required fields, and registers the users securely via Firebase Auth while storing metadata in Firestore.

### 2. Algorithmic Mentor Allocation

* Admins can use the "Auto-Allocate" feature.
* The algorithm balances the load across all available Faculty members within a department (up to their `maxStudents` capacity, typically 20).
* Students are assigned sequentially based on their Enrollment Number to ensure fair distribution.

### 3. The Issue Escalation Matrix

The platform features a multi-tiered ticketing system for student issues:

* A Student raises an issue (e.g., Academic, Financial, Personal).
* The Mentor attempts to resolve it. If unable, they escalate it to the appropriate active **Section Head**. Marks and class attendance corrections are handled by Admin through the academic-record workflow.
* If the Section Head cannot resolve it, they escalate it up the chain to the **HOD**.
* The HOD can resolve it or escalate it globally to the **Dean**.
* A complete audit trail (`escalationHistory`) is permanently attached to the issue.

### 4. Serverless WebRTC Video Meetings

The platform includes a built-in, Google Meet-style video conferencing tool that runs entirely peer-to-peer without a media server.

* **Signaling:** When users join a room, they exchange WebRTC SDP Offers/Answers and ICE Candidates by writing documents to a temporary Firestore collection.
* **Host Controls & Waiting Room:**
  * Mentors join immediately as Hosts.
  * Students join as Guests and are placed in a **Waiting Room**.
  * Mentors receive a ringing audio notification and a UI popup when someone waits.
  * Mentors can Admit/Deny specific students, or Admit/Deny all.
  * Mentors can kick disruptive participants, immediately terminating their peer connection.
* **Permanent End:** Mentors can "End Meeting for All," changing the database status to `COMPLETED` and instantly kicking all active participants while preventing future joins.
* **Advanced Screen Recording:** If a mentor clicks "Record", the browser captures the screen and tab audio, while the Web Audio API digitally mixes in the mentor's local microphone stream, ensuring a perfect two-way audio recording.

### 5. Digitized Paperless Mentorship Booklet (25% Mandatory Threshold)

* Replaces physical paperwork with a standardized 6-section digital cumulative record (Personal Profile, Health & Medical Records, Family Details, Academic History & CGPA, Co-curricular Activities, and Mentor Qualitative Feedback).
* **25% Onboarding Completion Lock:** To ensure baseline institutional records, students must complete at least 25% of their booklet during initial onboarding before full platform features unlock.
* **Accreditation Export:** Booklets can be exported as official, university-compliant PDF dossiers with a single click.

### 6. Gemini AI Academic Mentorship Copilot

* Integrated floating AI assistant widget with specialized academic super-prompter engineering.
* Assists students with semester goal setting, structured issue draft generation, revision calendars, and platform navigation.
* Includes built-in offline fallback knowledge base for instant answers to university mentorship policies.

### 7. Statutory Cells & Student Welfare

* Institutional account provisioning for key statutory committees: Anti-Ragging Cell, Internal Complaints Committee (ICC), SC/ST Cell, and Student Grievance Redressal.
* Confidential escalation pathways directly routing sensitive student issues to designated institutional cells.

### 8. Official Android Mobile Application

* Full-featured Android client (`com.lumina.mentormentee`) packaged with hardware camera/microphone support for live WebRTC meetings.
* **Zero Browser Error Screens:** Custom WebView error suppression eliminates generic browser errors and displays a branded, graceful reconnect screen.
* **Instant Auto-Reconnect:** Seamlessly re-establishes user sessions as soon as mobile data or Wi-Fi connectivity is restored.

### Admissions, Results, and Class Attendance

* **Admission Cell:** The Admission Cell dashboard accepts CSV/Excel student lists, checks duplicate emails and enrollment numbers, provisions approved student accounts, and stores course, course duration, FY/SY/TY/LY year, class, admission year, and academic year on the student profile. Course durations and the active academic year are configurable from the same dashboard.
* **Marks and progression:** Admins use the Marks tab on the Admin Dashboard to import semester results by enrollment number and record progression decisions. SGPA, CGPA, backlogs, exam label, academic year, and subject marks are retained as academic result records and summarized on the student profile.
* **Attendance:** Admins use the Attendance tab on the Admin Dashboard to mark class registers or upload a CSV attendance register. Attendance percentages and risk summaries are recalculated on the student profile; attendance at or below 40% is flagged as Low Attendance for students and mentors.
* **Student and Mentor Views:** Students can see their semester results and attendance history in Academic Record. Assigned mentors see the updated course, year, result summary, attendance, and risk status in their student lists.

### Automated Student Support Meetings

* The platform creates a mentor meeting request when recorded attendance is **40% or lower**, CGPA/latest SGPA is **below 6.0/10**, or the latest subject average is **below 50%**. Missing records do not count as low attendance or low marks.
* Each request is linked to the student's assigned mentor. The mentor and student receive notifications, and the request stays pending until the mentor chooses a meeting time.
* Attendance recalculation, result publication, mentor assignment, and mentor dashboard review all check for eligible students. Requests are deduplicated for the same active concern and can be raised again after the student recovers and the concern returns.
* Mentors can generate and save an AI meeting agenda using the recorded support signals. The agenda asks the mentor to confirm records with the student and does not guess why attendance or marks are low.

### Voice Controls

* The microphone assistant works across the role-based pages, including meeting controls. After pressing **Start speaking**, it listens continuously until the user says “stop”. Users can name a page, say a visible button or link, fill or clear a labeled field, choose a menu option, or ask the AI copilot a question.
* Examples: “open meetings”, “arrange support meeting for Asha”, “fill topic with exam planning”, “select Tuesday from meeting day”, and “read this page”.
* Approval, rejection, deletion, publishing, sign-out, and form submission actions ask for a spoken “confirm”. Read-aloud pauses during a live call to prevent audio feedback.

## Directory Structure

* `/frontend/index.html`: The main entry point.
* `/frontend/css/`: Modular stylesheets (`main.css`, `dashboard.css`, `meeting.css`).
* `/frontend/js/router.js`: Core SPA navigation logic.
* `/frontend/js/services.js`: Browser data services; Firebase client operations are constrained by the deployed security rules.
* `/frontend/js/auth.js`: Server-session authentication client.
* `/backend/app/`: FastAPI routes, authorization dependencies, services, and Firebase Admin SDK access.
* `/frontend/js/pages/`: Controller logic for every specific dashboard view (Admin, Dean, HOD, Mentor, Section, Student).
* `/frontend/js/webrtc/`: WebRTC peer connection, media capture, and Firestore signaling logic.

## Local Setup & Deployment

The frontend and backend are separate deployments. Configure the Firebase project, deploy the API, then serve the frontend from an origin allowed by the API's `CORS_ORIGINS` setting.

1. **Firebase Setup**:
   * Create a Firebase project.
   * Enable **Authentication** (Email/Password).
   * Enable **Firestore Database**.
2. **Configuration**: Set `FIREBASE_CREDENTIALS_JSON`, `FIREBASE_PROJECT_ID`, `FIREBASE_WEB_API_KEY`, and provider secrets in the backend environment. The Firebase Web API key in `frontend/js/firebase-init.js` is public client configuration, not an Admin credential; restrict it in Google Cloud and configure Firebase Auth and App Check protections for the deployed app. Never put service-account credentials or AI/provider secrets in frontend files.
3. **Local Development**: Copy `backend/.env.example` to `backend/.env`, fill in the Firebase values, and keep `SESSION_COOKIE_SECURE=false` only for local HTTP development. Start the API in one terminal:

   ```powershell
   cd backend
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   uvicorn app.main:app --reload --port 8000
   ```

   Serve the frontend in a second terminal:

   ```powershell
   cd frontend
   python -m http.server 4173
   ```

   For local frontend development, `config.js` selects the API at `http://localhost:8000`; the backend CORS allow-list in `.env.example` includes the frontend origin on port 4173. Use HTTPS, `SESSION_COOKIE_SECURE=true`, and an exact production CORS origin for deployments.

4. **Deployment**: Deploy the backend first, set its CORS allow-list to the exact frontend origin, then deploy the frontend. The SPA routing requires a redirect rule (included in `_redirects` and `netlify.toml` for Netlify) to map all routes to `index.html`.

## Scaling Risks & Architectural Considerations

While the MVP is robust for early adoption, there are important architectural trade-offs to keep in mind as the platform scales:

### 1. WebRTC Signaling over Firestore

Relying on Firestore for WebRTC signaling (SDP/ICE candidate exchange) is functional but inherently fragile at scale.

* **Costs:** High chatty read/write operations during connection establishment can drive up Firestore billing.
* **State Management:** Stale ICE candidates, orphan room documents, and race conditions during multi-participant joins require careful handling and regular garbage collection.
* **Future Mitigation:** Transitioning to a dedicated WebSocket server (e.g., Socket.io or WebRTC specific SFU/TURN solutions like Mediasoup or LiveKit) will be necessary for large, stable, multi-party meetings.

### 2. Client and Backend State Integrity

"No backend" operationally simplifies deployment, but it pushes massive responsibilities onto the client-side logic and Firestore Security Rules.

* The "backend" still exists; it is just decentralized across client-side services, Firebase Auth logic, and Firestore listeners.
* **Security & Integrity:** Protecting the system requires incredibly rigorous, battle-tested `firestore.rules` to prevent malicious writes, privilege escalation, and corrupted state changes.

### 3. Complex Role-Based Access Control (RBAC)

With 6 different organizational roles (Student, Mentor, Section Head, HOD, Dean, Admin), the risk of visibility leaks and logic bugs increases exponentially.

* **Workflow Fragility:** Ensuring that approval logic routes correctly, CSV imports don't create malformed data, and users only see their designated data silos is the highest-risk area for bugs.
* **Future Mitigation:** Implement comprehensive End-to-End (E2E) testing specifically focused on role-based dashboard visibility and escalation routing to ensure data never moves to the wrong tier.

---

## 👥 Project Guidance & Contributors

* **Faculty Guide**: **Dr. Nilesh N. Thorat** — Assistant Professor (Faculty Mentorship & Project Governance)
* **Student Team Lead**: **Atharva S. Gandhi** — Lead Platform Architect & Developer
* **Contributor**: **Vaibhav Bariyar** — Student Team Member (Feature Implementation & Testing)
* **Contributor**: **Satwik Dhole** — Student Team Member (Platform Development & Feature Enhancements)

<!-- v1.37 Institutional Release Update -->
<!-- v1.38 Institutional Release Update -->
<!-- v1.39 Institutional Release Update -->
<!-- v1.40 Institutional Release Update -->
<!-- v1.41 Institutional Release Update -->
<!-- v1.42 Institutional Release Update -->
<!-- v1.43 Institutional Release Update -->
<!-- v1.44 Institutional Release Update -->
<!-- v1.45 Institutional Release Update -->
<!-- v1.46 Institutional Release Update -->
<!-- v1.47 Institutional Release Update -->
<!-- v1.48 Institutional Release Update -->
<!-- v1.49 Institutional Release Update -->
<!-- v1.50 Institutional Release Update -->
<!-- v1.51 Institutional Release Update -->
<!-- v1.52 Institutional Release Update -->
<!-- v1.53 Institutional Release Update -->
<!-- v1.54 Institutional Release Update -->
<!-- v1.55 Institutional Release Update -->
<!-- v1.56 Institutional Release Update -->
<!-- v1.57 Institutional Release Update -->
<!-- v1.58 Institutional Release Update -->
<!-- v1.59 Institutional Release Update -->
<!-- release-milestone-v1.46 -->
<!-- release-milestone-v1.47 -->
<!-- release-milestone-v1.48 -->
<!-- release-milestone-v1.49 -->
<!-- release-milestone-v1.50 -->
<!-- release-milestone-v1.51 -->
<!-- release-milestone-v1.52 -->
<!-- release-milestone-v1.53 -->
<!-- release-milestone-v1.54 -->
<!-- release-milestone-v1.55 -->
<!-- release-milestone-v1.56 -->
<!-- release-milestone-v1.57 -->
<!-- release-milestone-v1.58 -->
<!-- release-milestone-v1.59 -->
