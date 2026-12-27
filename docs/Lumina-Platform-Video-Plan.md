# Lumina platform video — 5 minute full feature tour

**Format:** 16:9, 1080p, narrated overview. Use an animated intro, then real app screens from the demo roles. Keep the pace brisk and use short screen captures with clear section labels.

## Time-coded video script

| Time | Picture / screen capture | Narration |
|---|---|---|
| 0:00–0:18 | Animated Lumina title. Academic progress, mentorship, and support orbit into the logo. Cut to the public landing page. | “Welcome to Lumina, MIT-ADT University’s mentorship and student support platform. It brings student records, academic progress, mentor conversations, meetings, and institutional follow-up into one connected workspace.” |
| 0:18–0:38 | Landing page purpose/features; sign-in page; brief role selector/dashboard transition graphic. | “People sign in with approved university accounts. Lumina verifies the account and opens a role-specific workspace for a student, mentor, Section Head, HOD, Dean, or administrator. Each role sees the tools and records needed for its work.” |
| 0:38–1:18 | Student dashboard, academic record, booklet/profile, tasks, notifications, AI Copilot. Keep the demo student synthetic. | “Students begin with their dashboard and assigned mentor. They can update their profile and digital mentorship booklet, check published marks and attendance, manage tasks, and see notifications. The academic record brings semester results, SGPA and CGPA summaries, backlogs, and attendance history together. The AI Copilot can help with study planning, revision schedules, and drafting a question for the right support team.” |
| 1:18–2:10 | Faculty/mentor dashboard and student list; mentor booklet; meeting calendar; notes/action items; mentor reports with charts/export controls. | “Mentors review their mentee roster, academic indicators, attendance, booklet, and open follow-ups. They can prepare meeting notes, assign action items, and track progress. The faculty reports area summarizes mentee progress and support activity, with report and export options for review. A low attendance, low result, or student request can lead to a support meeting with the assigned mentor.” |
| 2:10–2:52 | Meeting request → mentor schedules → waiting room → admit → WebRTC call. Show meeting controls and recording UI without real people or private audio. | “A student requests a meeting or receives a support follow-up. The mentor sets a time, and both receive an update. The student joins the waiting room; the mentor admits or denies entry. Audio and video connect peer to peer, with chat and screen sharing available. The mentor can end the meeting for everyone, record when appropriate, then save notes and next steps.” |
| 2:52–3:28 | Issue submission and escalation track: student → mentor → Section Head → HOD → Dean. Cut to Section Head admission/section dashboard. | “For an issue, the student submits a request and tracks its status. The mentor tries to resolve it first. If it needs another team, the case moves to the relevant Section Head, then the HOD, and, when necessary, the Dean. Each handoff keeps the status and escalation history. Section workspaces also support routed section tasks such as admission intake.” |
| 3:28–4:10 | HOD risk students, management, reports and allocation; Dean analytics/reports/escalations. Brief synthetic student/faculty chart views. | “HODs manage department operations, review at-risk students, reports, staff and student directories, bulk imports, and mentor allocation. Deans see institution-wide analytics, management and reports, and review the highest-level escalations. Department and faculty reporting helps leadership follow progress without losing the connection to the student’s support journey.” |
| 4:10–4:42 | Admin dashboard; user/department tools; marks import; attendance; allocation; booklet compliance; CSV templates/export center; security and infrastructure pages. | “Administrators provision accounts, manage departments and settings, and allocate students to mentors. They publish semester results and record or import attendance. They can review booklet completion, download allocation and booklet reports, use CSV templates for imports, and check compliance, security logs, and infrastructure health. Admissions data and academic progression stay connected to student and mentor views.” |
| 4:42–5:00 | Quick montage: voice assistant, chat, notification, report export, mobile responsive view. End card. | “Lumina also includes chat, notifications, voice navigation, report exports, and an Android experience. From the student’s first update to faculty reporting and university oversight, the platform keeps the next step visible. Thank you for watching.” |

## Capture order

1. Record the animated opening and public landing page.
2. Use the six demo role accounts in `lumina-demo-credentials.json` for the role transitions. The deployed API rejects `MENTOR` as an account role, so the mentor demo uses the `FACULTY` role, which routes to the mentor workspace.
3. Capture student dashboard, academics, booklet/profile, tasks, notifications, and AI. Keep all shown student data synthetic.
4. Capture mentor students, booklet, meeting controls, notes/action items, and **Mentor Reports**. Include a report/chart and its available export controls.
5. Capture one meeting flow: request, mentor schedule, waiting room, admission, call controls, end meeting, notes/recording UI.
6. Capture issue status and the role handoff path. Capture Section Head intake, HOD risk/management/reports/allocation, and Dean analytics/reports/escalations.
7. Capture Admin user management, departments, allocation, marks, attendance, booklet compliance, import templates, export center, security logs, and infrastructure.
8. Finish with voice, chat, notifications, report export, and a mobile-sized view. Use short cuts and captions to fit the five-minute runtime.

## Privacy-safe recording notes

- Show synthetic demo accounts and records only. Do not expose real names, emails, phone numbers, marks, issue descriptions, or notification previews from the live institution.
- For staff dashboards that aggregate real records, frame the capture on charts and page controls, or cover identifying rows before recording.
- Do not submit production marks or attendance, create real student issues, or invite real people to meetings. Keep demo meeting actions between the demo accounts.
- Keep account passwords out of the footage and captions. The local demo credential file is ignored by Git.

## Export target

Export H.264 MP4 at 1920×1080, 30 fps, with voice narration and readable captions. Keep the final cut to 5:00; use fast, labeled feature shots so the full platform fits without dwelling on sensitive tables.

## Current rendered draft

`Lumina-Platform-Overview.mp4` is a five-minute H.264 1080p draft with synthetic, privacy-safe screen illustrations. `Lumina-Platform-Overview.srt` contains the narration text as timed captions. It has no voice audio because the local speech synthesis service has no installed voice. The draft does not contain live app screen recordings; use the capture order above to replace the illustrated panels with a privacy-reviewed walkthrough before presenting it as a real app demo.
