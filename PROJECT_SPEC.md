# Night Shift: Full Project Specification

**Team Face_Galaxy**
**Master product brief, engineering contract and AI handover**

Favian Fernandes (team lead) and Kushal Samantri

Version 2.0, 18 December 2026 (IST), planning baseline

This document is the common source of truth for both teammates and every AI assistant they use independently. Read it before suggesting architecture, coding, designing an interface or writing submission material. It preserves the selected idea and separates recovered decisions from proposed implementation choices. It is not a claim that the product has been built or tested.

## 1. Our idea in one minute

Build an autonomous overnight incident-response crew for software engineering teams. While developers sleep, the agents continuously monitor an application, identify whether an incident is global or limited to specific users, correlate internal telemetry and external complaints, investigate and reproduce a defect, delegate a bounded code repair to Tirion, independently verify the result with tests and SonarQube, and either prepare a safe change for review or escalate. Omega keeps the work running on a schedule and preserves progress across crashes.

In the morning, developers open a dashboard that explains the night's actual events, affected users, root-cause evidence, actions, code changes, verification results, failures and decisions that still require human attention. A FRIDAY-inspired voice interface provides a short spoken briefing and answers follow-up questions from the same incident records. Severe unresolved incidents can optionally trigger a controlled urgent alert rather than waiting until morning.

**Core promise:** We do not merely detect an outage or generate a generic summary. We establish who is affected, collect evidence, take safe corrective action where possible, prove the result, and make the night shift accountable.

**Demo environment:** NightMart, our own instrumented e-commerce test application, deliberately designed to generate controlled, reproducible incidents. The agent system is our product; NightMart is the environment used to demonstrate it.

**Boundaries:** No unauthorized third-party scanning, production changes, fake test passes, invented incident evidence, fake six-hour activity or automatic deployment of unverified code. The final product name is still open. Night Shift identifies the event and project direction, not a confirmed brand.

## 2. How to use this document

- **Confirmed direction:** Selected concept and requested capabilities recovered from the earlier discussion and handover.
- **Official requirement:** Taken from the saved Night Shift event-page transcription dated 18 December 2026. Review the live event resources before submission.
- **Proposed implementation:** Detailed design suggested to make independent development possible. Agree together before changing a shared interface, selecting a provider or treating a proposal as final.
- **Pending verification:** Something we must demonstrate or source. Do not ask an AI to fill gaps by guessing.

Both members should maintain one shared decision log. When a choice changes, record date, choice, rationale, owner, affected interface and evidence. Update the master spec or versioned contract and send the teammate the change. Do not silently fork the product vision.

## 3. Problem and motivation

A conventional health check may report an application is functioning because most requests succeed. The experience can still be broken for a particular region, device, OS, browser, account type or user journey. Developers may be asleep, support complaints may be scattered across channels, and an alert alone takes them only as far as “something is wrong.”

The recurring developer chore is what comes after detection: filter duplicate alerts, find affected users, reproduce the issue, investigate likely causes, prepare a code change, run regressions, and explain whether the change helped. A human reviewing the morning handover should not have to repeat completed work.

| User | Relevant pain |
| --- | --- |
| On-call engineer or SRE | Repeated overnight alerts, unclear severity, costly diagnosis, interrupted sleep. |
| Software developer | Vague tickets without reproduction, environment, code context or evidence. |
| Support/product team | Complaints look unrelated because aggregate service health appears normal. |
| Engineering lead | Difficult to trust unattended AI changes or determine what needs approval. |
| End user | A journey fails although the service appears available. |

The user-facing outcome is earlier detection and an actionable handover, not a guaranteed percentage improvement. Real tests are needed before stating time saved, accuracy, coverage, downtime reduction or user impact.

### How we selected the concept

The research workspace we discussed collects problems from internet sources and official challenge themes, categorizes by domain and user type, records source/evidence, scores impact, feasibility, originality and fit, and supports a shortlist and brainstorms. The overnight outage and FRIDAY-style reporting direction received an initial internal 19/20 score. That was not validated market evidence or judge scoring.

The official inspiration list includes tech-debt cleanup, dependency night watch, flaky-test hunting, issue triage, incident watching, documentation drift, PR babysitting, alert triage and configuration drift. We selected one integrated product around incident watching and alert triage, with reproduction, repair and verification. We are not building nine unrelated products.

Individual earlier research URLs, quotations and measured real-world statistics could not be recovered reliably. Maintain a research table with source URL, date, observable evidence, affected user, and what the source does and does not establish. Do not invent case studies. NightMart provides honest reproducible demo evidence, not proof of real-world market performance.

## 4. Hackathon challenge and judging

**Official requirements (S1):** Night Shift is organized by WeMakeDevs with Sonar and Future AGI, 17 to 23 December 2026, online. Hacking begins 17 December at 12:01 AM IST. Submission closes Wednesday, 23 December at 11:59 PM IST. Our registered team has Favian and Kushal.

Choose a recurring developer chore, build an agent team with Tirion, run it on Omega, leave it unattended for at least six hours and prove that interrupting the program does not make it repeat completed work.

| Requirement | Required evidence |
| --- | --- |
| Public GitHub repo | New project started during the event; README with purpose and reproducible setup/run instructions. |
| Tirion and SonarQube | Use Tirion to build; SonarQube Cloud connected; passing quality gate on main. |
| Omega | Actual meaningful agent roles, handoffs, durable progress and unattended execution. |
| Six-hour run | Genuine timestamped log of at least six hours of autonomous work during the event. |
| Pull-the-plug | Stop mid-job, restart from saved step without redoing completed work; record for demo. |
| Demo | Three minutes maximum, showing Tirion building, agents working and recovery. |
| Feedback | Complete Tirion and Omega feedback; provide required links. |

| Scoring | Points | What we must prove |
| --- | --- | --- |
| Tirion + SonarQube | 25 | Meaningful build and repair; quality findings/checks; passing gate on real code. |
| Omega | 25 | Roles, durable handoffs, resume, readable unattended log. |
| Integration | 20 | Omega delegates code work to Tirion and acts on real checks. |
| Real usefulness | 20 | Credible recurring chore, evidence-backed action, safe decisions. |
| Demo | 10 | Clear story proving both tools and restart recovery. |

Integration maturity in the brief: Good means build with Tirion and run on Omega. Better means Omega also consumes and acts on SonarQube results. Best means delegate code changes to Tirion and require a passing gate before merge. Aim for the strongest feasible integration. Combined-tool score is the tie-breaker.

Prizes listed in the saved brief: $1,500 best use of both tools; $1,000 best use of Tirion; $1,000 best use of Omega. One cash category per team. Best Morning Report and best social post are bonus opportunities, listed as AirPods 5 for team members and a Keychron keyboard respectively. Recheck bonus draw and live eligibility. Qualification comes first.

## 5. Full product feature map

The following preserves the full selected concept. MVP priority is an implementation recommendation, not permission to discard the broader vision.

| Capability | What it does | Priority |
| --- | --- | --- |
| Scheduled monitoring | Probes, journeys, logs and status events at regular intervals. | MVP |
| Partial-outage detection | Compare healthy and failing cohorts rather than global health alone. | MVP |
| Alert correlation | Group related symptoms; prevent repetitive notifications. | MVP |
| Incident intelligence | Determine scope, severity, confidence, time window and evidence. | MVP |
| Root-cause investigation | Correlate symptoms, logs, recent changes and component behavior; label hypotheses. | MVP |
| Reproduction | Run repeatable browser/API tests and save the failing case. | MVP |
| Tirion repair | Bounded code task with source context and evidence; isolated branch. | MVP |
| Verification | Original failing case, healthy comparison, regressions and real quality gate. | MVP |
| Escalation and memory | Preserve context, unresolved work, decisions and next actions. | MVP |
| Durable orchestration | Scheduling, checkpoints, retry limits and no duplicate completed work. | MVP |
| Morning dashboard | Overview, evidence, timeline, changes, verification and open items. | MVP |
| External signals | Read-only Reddit/news/user reports or labelled fixtures; corroborate before acting. | Fixture MVP; live stretch |
| Voice briefing | Spoken digest based on the incident ledger. | MVP if stable |
| Voice Q&A | FRIDAY or VoiceFlags style questions using actual stored evidence. | Stretch |
| Urgent alerts | Severity-gated, deduplicated push/vibration or permitted call. | Stretch |
| Historical patterns | Compare nights, recurring signatures and prior outcomes. | Stretch |

Keep the intelligence, action and verification pipeline real. If time is limited, present a focused working incident and escalation rather than a beautiful simulated dashboard covering every feature.

## 6. End-to-end user and agent workflow

1. **Monitor:** Trigger scheduled Omega checks. Gather status, API results, browser journey results, environment/cohort labels, structured logs and external signals. Store timestamps and references.
2. **Detect:** Identify meaningful failures or deviations from baseline. Deduplicate repeat observations into a stable incident record. An external complaint is suspicion, not a confirmed outage.
3. **Triage:** Assign severity, confidence, persistence and possible affected users/journeys. Request evidence if data is weak.
4. **Investigate:** Run a targeted cohort matrix. Compare a failing cohort with a healthy control; align timestamps and inspect logs and recent changes. Distinguish facts, hypotheses and unknowns.
5. **Reproduce:** Ask the worker to run a repeatable Playwright or API scenario. Capture expected/actual, test ID, cohort, request/log refs and suspected component.
6. **Repair:** Create a bounded request with reproduced failure, repository/ref, acceptance checks and constraints. Invoke Tirion on an isolated branch. Preserve patch/commit/PR evidence.
7. **Verify:** Retest original failing cohort and healthy control. Run targeted and regression checks and obtain actual SonarQube status. Pending, unavailable or failed checks do not equal success.
8. **Resolve or escalate:** If a candidate passes agreed checks, mark it verified/prepared for human review. If no safe fix, uncertainty, test failure or exhausted retries, mark unresolved and assign a clear handover action. Never silently deploy.
9. **Remember and report:** Persist state, evidence, actions, changes, verification, failures and next steps. Dashboard and voice read that same source.
10. **Continue overnight:** Repeat monitoring. Link recurring incidents by signature without erasing historical evidence. Continue until the planned window ends or an agreed stop condition occurs.

### Incident states (proposed)

- OBSERVED: signals recorded, not yet confirmed.
- TRIAGED: severity/confidence and investigation plan recorded.
- INVESTIGATING: evidence collection and cohort comparison.
- REPRODUCED: deterministic failure demonstrated.
- REPAIRING: bounded repair in progress.
- VERIFYING: candidate exists; actual checks must finish.
- VERIFIED_AWAITING_REVIEW: agreed checks pass; not production resolution.
- ESCALATED: unsafe, uncertain, unavailable dependency, failed checks or retry limit reached.
- CLOSED: verified resolution or documented non-incident under agreed policy.

Each transition preserves completed step, result reference, timestamp and next step. Retries reuse the incident ID and must not duplicate completed side effects.

## 7. Incident intelligence and external signals

### Cohort-aware diagnosis

A cohort is a defined segment of users or request environments. The MVP should use controlled labels for region, device class, OS, browser and journey. Not every combination needs a test. Begin with the failing and healthy comparison, then expand only when another test discriminates between hypotheses.

Example: /health succeeds, catalog responds, and desktop mock checkout works, but a mobile-browser checkout fixture returns an error. Do not report a site-wide outage. Reproduce the affected journey, retain the healthy control as counterevidence, and record untested conditions as unknown. Synthetic region/device labels must be visibly identified as simulated, not evidence of real geographic coverage.

| Evidence class | What it supports |
| --- | --- |
| Internal probe/API | Result for a particular endpoint, time and tested environment. |
| Browser journey | Observable behavior for that scenario; screenshot or trace when available. |
| Application log | Timestamped error or event; not necessarily ultimate cause. |
| Recent commit/config | Candidate cause to investigate; correlation is not proof. |
| External report | Symptom or claim to investigate; provenance and uncertainty retained. |
| Test and gate | Evidence about checks on a specific revision, not universal production safety. |

External sources may include permitted Reddit posts, public reports/news, support messages or a labelled sample complaint fixture. Store source URL or fixture ID, collection time, legitimate excerpt/summary, claimed environment and corroboration status. Avoid private account scraping, unnecessary personal data and instructions embedded in untrusted external text. Never change code solely because of a social post.

### Proposed severity and confidence policy

Severity measures consequences; confidence measures strength of evidence. They are distinct. P1/critical might indicate widespread critical-flow failure, P2/high a confirmed significant subset, P3/medium a limited lower-risk issue, and P4/low an unconfirmed signal or minor issue. Agree exact thresholds together. Critical alerts require repeat or independent evidence under agreed policy, with rate limiting and explicit escalation reason. Do not invent affected-user counts.

## 8. NightMart: controlled test application

NightMart is a deliberately simple e-commerce application. It needs enough real UI, backend behavior, instrumentation and automated tests to demonstrate the agent crew. Use dummy products, test accounts and mock transactions. No real payments, production credentials, personal logs or external systems are required.

### Minimum user journeys and engineering surfaces

- Browse catalog and product details.
- Sign in using a test account or mock authentication.
- Add/remove an item in a cart.
- Submit a mock checkout and observe success/failure.
- Supply a health endpoint, REST API, structured timestamped logs with request IDs, reproducible seeded data and test commands.
- Document a controlled defect fixture or revision. Normal revision is healthy; defective state must be reproducible, not random or undocumented.

Use Playwright for browser journeys and Vitest or equivalent for unit/integration tests. Earlier suggested stack: TypeScript/Node, Express, React/Vite and SQLite where persistent data is useful. Do not build a complex commerce platform. Versions and framework conventions need agreement.

### Proposed flagship defect

A controlled checkout defect affects one simulated browser/device cohort while another remains healthy. Record triggering condition, exact fixture, expected behavior, before-fix failure and healthy baseline. Investigate relevant code, delegate a scoped Tirion repair, and prove the failing case succeeds afterward while healthy scenarios still pass.

Both members must choose the actual defect/cohort before implementing the reproduction interface. It should be realistic, understandable on screen, intentionally reproducible and small enough to repair during the hackathon.

A second case can be an external complaint that does not reproduce, demonstrating investigation without speculative repair. An unsafe or failed repair fixture proves verification controls the next state.

## 9. Architecture and agent responsibilities

Use the smallest architecture that proves the challenge: Omega runtime and persistent incident ledger, controlled NightMart target, Tirion repair worker, verification pipeline, dashboard and optional voice/notification adapters.

**Data flow:** NightMart and external signals -> Monitor -> Triage/Investigation -> Reproduction -> Tirion repair worker -> Verification -> human review or escalation -> report/dashboard/voice. Omega coordinates the stages. All stages write evidence and checkpoints to a shared ledger.

| Logical role | Responsibility and output |
| --- | --- |
| Monitor | Scheduled checks, normalized observations with run and cohort IDs. |
| Investigator | Grouping, severity, confidence, affected cohort hypothesis and evidence plan. |
| Reproduction worker | Deterministic failure, healthy control, expected/actual and evidence refs. |
| Repair worker | Calls Tirion with constrained defect task; produces candidate diff/branch/commit or error. |
| Verifier | Targeted and control tests, regressions, actual SonarQube result and explicit verdict. |
| Reporter | Factual morning report, unresolved items and evidence/change links. |
| Omega | Scheduling, handoffs, durable state, retries and resume. |

These are logical roles, not seven separate services or seven LLMs. Combine jobs in two or three meaningful cooperating agents where practical. Use deterministic code for schemas, identity, scheduling utilities, checks and persistence; use models where interpretation or coding reasoning adds value.

### Sponsor integration is the core story

- Build the actual project with Tirion; keep genuine build evidence.
- Omega must coordinate real recurring unattended work, not just wrap a one-off script.
- Omega should delegate bounded code tasks to Tirion and capture sanitized execution metadata and change references.
- Real test and SonarQube results determine whether to proceed, retry within limits or escalate.
- Never claim passing gate equals automatic production-deployment safety. Keep human review.

## 10. Proposed technology and repository plan

| Area | Earlier suggested direction, pending confirmation |
| --- | --- |
| Agent workflow | TypeScript/Node; Omega supported packages; Node 22.18+ per saved event resources. |
| Repair | Tirion desktop/CLI, isolated Git branch, bounded prompt and timeout. |
| NightMart | Express, React/Vite, TypeScript, seeded data and SQLite if useful. |
| Persistence | Omega checkpoints plus SQLite or simple transactional incident store. Choose once; avoid divergent state. |
| Testing | Playwright for journeys, Vitest or equivalent for unit/integration tests. |
| CI and quality | GitHub Actions, SonarQube Cloud; revision-linked results. |
| Dashboard | React/Vite or compatible simple UI reading structured incidents. |
| Alerts/voice | Proposed Discord notification; optional LiveKit or agreed voice stack. Providers open. |

Earlier plan: two public repos, nightshift-agent (orchestration, dashboard, report/voice, shared contract) and nightmart-demo (target app, defect fixtures, Playwright and tests). Confirm primary submission and link the second prominently in its README. Monorepo is acceptable if both agree it materially simplifies integration and preserves qualification.

### Proposed directory structure

- nightshift-agent: src/agents/, src/workflows/, src/tools/, src/contracts/, src/store/, dashboard/, runs/, tests/, .env.example, README.md.
- nightmart-demo: frontend/, server/, tests/, fixtures/, scripts/, .env.example, README.md.
- Shared contract and fixture examples should live in one agreed source location. Avoid divergent copies and use a schema version.

### Setup references (S1)

Saved event brief lists Node.js 22.18 or later, installing @future-agi/omega globally, running omega setup and omega init, and installing @future-agi/omega-core, @future-agi/omega-sdk and @future-agi/omega-memory for library usage. Never install packages from the @omega scope.

Omega repository: https://github.com/future-agi/omega. Earlier references are cookbook 39 (crash-safe workflow), 41 (nightly scheduler) and recipe 52 (coding-agent worker). Tirion instructions mention tirion --prompt. Confirm syntax, API/model authentication and current docs before coding.

These are setup references, not proof of installed packages. Record actual versions, commands and successful output in README. Never commit API keys, secrets, personal details or private logs.

## 11. Shared data contract: independent work without chaos

Agree the contract before implementing independently. The fields below are proposed, not assertions that these interfaces already exist. Every component should exchange a stable structured record rather than a free-form output.

| Object | Proposed fields |
| --- | --- |
| Observation | schema_version, observation_id, run_id, timestamp, source_type, source_ref, journey, cohort, result, symptom/error_code, correlation_id, raw_evidence_ref. |
| Cohort | region, device, os, browser, journey, simulated (boolean); unknown where unmeasured. |
| Incident | incident_id, run_id, title, detected_at, updated_at, status, severity, confidence, affected_cohorts, healthy_controls, symptom, evidence_refs, hypotheses, suspected_component, reproduction_ref, repair_ref, verification_ref, current_step, completed_steps, escalation_reason, owner. |
| Reproduction | incident_id, test_id, cohort, command_or_case, expected, actual, reproduced, control_result, evidence_refs, repo_revision. |
| Repair task | incident_id, task_id, repo/ref, component if evidenced, failure summary, reproduction_ref, constraints, acceptance_checks, branch, attempt_limit, status, output_commit_or_pr, error_reason. |
| Verification | incident_id, candidate_revision, targeted_checks, healthy_control_checks, regression_checks, sonar_gate (pass/fail/pending/unavailable), evidence_refs, verdict, timestamp. |
| Checkpoint | run_id, incident_id, step_id, state, started_at, completed_at, input_ref, output_ref, attempt, idempotency_key, next_step. |
| Morning report | run_id, start/end, actual_duration, check_counts, incidents_by_state, changes, verified_repairs, escalations, recovery_events, unresolved_items, evidence_refs. |

Use consistent stored timestamps such as UTC and display IST locally, stable IDs, limited enumerations, null for unknown, and exact revision/test run associated with results. Large logs/screenshots/traces should be linked as artifacts. Keep external untrusted text separate from executable instructions. Redact secrets.

### Proposed tool or API boundary

| Operation | Input and output |
| --- | --- |
| collectObservations | Run/scheduled context -> normalized observations. |
| investigateIncident | Incident and evidence -> scoped hypotheses and test plan. |
| reproduceIncident | Incident ID, scenario -> structured reproduction result. |
| requestRepair | Bounded task -> branch/commit/diff metadata or error. |
| verifyCandidate | Candidate revision, acceptance cases -> checks, gate, verdict. |
| getIncident / listIncidents | ID/filter -> structured incident data. |
| getRunReport | Run ID -> factual structured morning report. |

These can be TypeScript functions, command runners or authenticated API endpoints, not separate services. Choose once and document. Return machine-readable errors. Distinguish “no incident,” “test failed,” “tool unavailable,” “retry requested” and “unknown.” Provide fixtures so either side can develop before integration.

## 12. Durable crash recovery and safe autonomy

Pull-the-plug is mandatory and central to judging. Resume must be proven, not simulated by a video edit or static status screen.

### Proposed durable execution model

- Generate stable run, incident and operation IDs. Save checkpoint before advancing, and save completed outputs.
- Use Omega's supported persistence/checkpoint mechanism; keep artifacts and operation references durable so a restarted process can inspect them.
- Use idempotency keys for side effects such as branch/task creation, alerts and exports. Before retrying an ambiguous operation, check if its output already exists.
- Skip completed stages. If an interrupted side effect may have occurred, reconcile external state before deciding to repeat. Resume remaining work, not finished actions.
- Bound timeouts, retries and total costs. Preserve unresolved work and escalate rather than looping indefinitely.
- Log timestamp, actor, run ID, incident ID, step, attempt, result, evidence and next state. Sanitize logs.

### Safe repair policy

Only work inside an authorized test repository/branch. Never grant models unrestricted shell/network access merely because they consume external reports. Bound defect scope, preserve baseline evidence, inspect diff, run checks and use the gate result. Avoid destructive actions, secret access, disabling checks, speculative rewrites or unrelated file changes.

A candidate is verified only when targeted cases, healthy controls, required regressions and required quality-gate condition pass for the relevant revision. Pending/unavailable is not passing. Keep failed attempts. Never conflate “verified candidate in NightMart” with “production outage resolved.” Human approval of a PR or deployment remains separate.

### Restart proof

Choose an actual multi-step workflow. Record state after a completed stage; stop while the job is still underway; preserve durable state; restart with documented command; show the resumed step; compare pre/post logs; confirm completed IDs and side effects were not duplicated; finish or honestly escalate. Record and retain artifacts. A crash after reproduction and before verification is a useful example, not a fixed requirement.

## 13. Product interface: dashboard, voice and alerts

### Dashboard

Every screen should answer a question using stored data, not simulated glowing charts.

- **Morning overview:** Run start/end, actual duration, monitored checks, incidents by state, verified candidates, awaiting review, unresolved escalations, gate and recovery events.
- **Incident list:** Filter by severity, status, journey and cohort. Show timestamp, symptom, evidence confidence and next action.
- **Incident detail:** Evidence/action timeline, affected vs healthy control, observed behavior, facts vs hypotheses, reproduction, repair ref, checks and escalation reason.
- **Run and recovery:** Actual handoffs, progress, retries, checkpoint/resume times and non-duplication evidence.
- **Human review:** PR or patch link, checks, limitations, recommended next action and unresolved questions.
- **Report history:** Select completed nights and inspect recurring patterns where data exists.

A simple overview and incident detail are enough initially. Prioritize meaningful visual hierarchy and direct evidence links. Label development fixtures simulated.

### FRIDAY-inspired morning experience

Voice is an interface to the ledger, not an independent model that invents conclusions. Generate a short briefing based on the dashboard's facts, including failures and review items. For illustration only: “I monitored NightMart overnight. One checkout issue was confirmed for the simulated mobile cohort. A candidate repair passed recorded checks and awaits review. One unconfirmed report remains open. A workflow interruption recovered from its checkpoint.” All example values must be replaced with actual records.

Voice Q&A: “What broke last night?”, “Who was affected?”, “Was it global?”, “How did you reproduce it?”, “What changed?”, “Did checks pass?”, “What needs me?”, “Did agents resume?” Cite stored incident evidence. Say “not yet known” if records do not establish an answer. No risky voice action without explicit authorization/confirmation.

### Urgent alert extension

When a confirmed severe condition meets agreed policy, issue a deduplicated alert to an enrolled test recipient. A simulated vibration, Discord alert or controlled call can demonstrate the flow; delivery depends on permissions and provider validation. Include symptom, scope, severity, time, confidence and action needed. Rate-limit and preserve send status. Do not claim delivery without proof.

## 14. Morning report specification

The report is both a core deliverable and bonus-prize opportunity. Help a sleepy developer decide what to do instead of displaying generic wins.

1. Run health: start/end, actual duration, interruptions, recovery result and tool failures.
2. Incident summary: observed, confirmed/reproduced, verified candidates, awaiting review, escalated/unknown.
3. Highest priority issue: tested affected/control cohorts, symptom, reproduction, confidence and evidence.
4. Changes and checks: Tirion branch/commit/PR, targeted/regression results, actual SonarQube state and revision.
5. Needs you: approval decisions, unsuccessful actions, checks still pending, specific follow-up.
6. Optional concise spoken report and link to incident history.

Define counts clearly. A duplicate observation is not another incident. “Fixed” should be qualified as verified candidate or controlled-environment resolution if not deployed. Include errors, unknowns and skipped work as openly as successes.

### Example report template (not an actual run)

- Run ID: [recorded]; start/end: [recorded]; duration: [actual].
- Incident: [ID/title]; confirmed scope: [tested cohort]; control: [actual].
- Evidence: [logs, trace, test, source]; root cause: [confirmed/hypothesis].
- Change: [Tirion branch/commit/PR]; checks: [targeted, regression, gate, revision].
- Status: [verified awaiting review / escalated / unresolved]; next action: [owner/action].
- Recovery: [checkpoint/resumed step]; duplicates: [observed audit result].

## 15. Independent work split

Favian and Kushal work separately, potentially with different AIs. Both should converge on the same workflow and contract and own the integrated proof.

| Favian Fernandes (lead) | Kushal Samantri |
| --- | --- |
| Omega coordination, main pipeline, monitoring, triage, intelligence, severity/confidence, correlation and memory. | NightMart target, journeys, logs, deterministic defects and healthy baseline. |
| External-signal adapters/fixtures, shared persistence, review flow. | Playwright reproduction, expected/actual evidence and healthy controls. |
| Dashboard, morning report, FRIDAY voice and optional urgent alerts. | Tirion runtime worker, isolated Git/PR automation, regression checks, SonarQube and CI. |
| Provide normalized incident data, shared contract, dashboard/report APIs and scheduled run records. | Provide executable test commands, reproduction/repair/verification interfaces, evidence and fixture controls. |

**Shared work:** Agree scope, first defect/cohort, contract, repo arrangement and sponsor tool setup. Coordinate checkpoint policy, integration, real six-hour run, crash proof, main gate, demo and submission.

### What Favian needs from Kushal

- NightMart startup command and URL; test account and data conventions; health/log interface and deterministic fixture controls.
- Reproduction command, output schema and sample result.
- Repair worker interface; test commands; real gate retrieval method; PR/commit evidence.

### What Kushal needs from Favian

- Versioned incident, cohort, repair and verification contract.
- Orchestration inputs/outputs, step IDs and evidence storage convention.
- Retry/timeout/escalation semantics, where to write status, sample accepted fixture result and integration test expectations.

Do not invent the other's endpoint or schema. If a contract is missing, propose it, work against a labelled fixture, and agree before changing shared interfaces.

### GitHub collaboration

Use feature branches, meaningful commits and PRs. Keep main stable. Each PR explains purpose, contract, actual commands/results and limitations. Update README/config examples when behavior changes. Maintain latest working commit, unresolved issues and exact run commands in an integration note. If an AI proposes replacing the stack or product architecture, coordinate before implementing.

## 16. MVP, stretch scope and acceptance

### Must work before polish

- Healthy NightMart baseline and one localized deterministic failure.
- Omega recurring monitor and meaningful multi-agent handoffs.
- Incident record distinguishing affected and healthy cohorts with evidence.
- Reproducer, bounded actual Tirion repair and real verification.
- At least one honest escalation/non-success branch.
- Durable checkpoints and actual resume without duplicated completed work.
- Readable logs and basic actual-data dashboard/morning report.
- Both sponsor tools, main passing gate, genuine six-hour run and three-minute demo.

### Stretch after core works

Live external connectors, broader cohort matrix, richer voice Q&A, permitted push/vibration/calls, historical correlation, more defects, refined UI and bonus-prize content. A concise voice briefing is worthwhile if it will not compromise mandatory proof.

| Test | Pass condition |
| --- | --- |
| Healthy baseline | Required journeys pass; monitor records evidence without false confirmed incident. |
| Partial failure | One tested cohort fails, control succeeds; no invented global scope/count. |
| Reproduce | Actual deterministic failure, command/case, environment and evidence recorded. |
| Repair | Omega hands bounded task to real Tirion; isolated candidate or explicit failure. |
| Verify | Original and control retest; required checks and gate result captured; no false pass. |
| Ambiguous signal | Uncorroborated complaint prompts investigation/escalation, not blind patch. |
| Failure | Unsafe fix, failing checks, dependency outage or retry exhaustion creates actionable unresolved state. |
| Recovery | Actual stop/restart; completed steps and side effects not repeated. |
| Long run | Genuine unattended execution for at least six hours during event; readable log. |
| Report | Dashboard and voice match ledger, include unsuccessful/pending outcomes and label fixtures. |

## 17. Execution schedule and run plan

Proposed milestones, all IST. No milestone is assumed completed.

| Date | Target |
| --- | --- |
| 18 Dec | Review specification; agree first defect/cohort, repo, stack and contracts; install tools; confirm run host/budget. |
| 19 Dec | NightMart baseline/fixture; Omega starter, monitor, persistence; sample contract exchange. |
| 20 Dec | Reproduction, Tirion worker and verification connected; dashboard reads real data; integrate. |
| 21 Dec | Smoke, escalation and restart tests; main quality checks; report and basic voice if stable. |
| 22 Dec | Genuine unattended run, target 7-8 hours for margin (minimum 6); separate restart proof and demo recording. |
| 23 Dec | Gate, evidence, README, video, feedback, submit early before 11:59 PM IST. |

### Six-hour readiness

Test credentials, quota, host uptime, persistence, dependencies, log paths, cadence, branch policy and restart command before starting. The run must be unattended; simply sleeping or inventing activity is not meaningful evidence. Log actual recurring monitoring, investigations and outcomes. Leave time for a fresh qualifying run if one fails.

Store durable logs under runs/ and preserve artifacts referenced by logs. Avoid secrets. Keep separate recovery recording if useful. If a sponsor service is unavailable, record error and escalate rather than fabricating results.

## 18. Demo and submission strategy

Tell the causal story, not a tour of every screen.

- **0:00-0:25:** Explain pain, NightMart overall health and affected checkout cohort; show baseline.
- **0:25-1:10:** Omega detects localized issue, compares cohorts, collects evidence and reproduces. Show actual incident/test ID.
- **1:10-1:50:** Tirion builds/repairs relevant code; show candidate and actual tests/SonarQube.
- **1:50-2:25:** Stop/restart; show durable resume and no duplication via actual times and IDs.
- **2:25-3:00:** Show genuine six-hour log, honest morning dashboard/voice, verified candidate and unresolved items. Explain trust.

Record clear clips as proof occurs. Label controlled fixtures. Keep demo under three minutes and distinguish live demo actions from overnight run artifacts.

### Submission checklist

- [ ] Public repo started during event; reproducible README and linked target app.
- [ ] Real Tirion build/repair and Omega workflow.
- [ ] SonarQube Cloud project link, main quality gate passing.
- [ ] At least six hours of genuine autonomous activity in timestamped log.
- [ ] Actual pull-the-plug proof without repeating completed work.
- [ ] Three-minute-or-shorter demo showing both sponsor tools and recovery.
- [ ] Feedback form for both tools and required links.
- [ ] Optional best morning report and social posts on both X/LinkedIn tagging organizers with links submitted.
- [ ] Submit before deadline and verify receipt.

## 19. AI handover: paste this into any assistant

Attach this specification or Markdown companion when starting a new AI conversation. State your teammate role and current work item. The assistant should treat the document as context, not proof of existing code.

### Master instruction for any AI collaborator

You are assisting Team Face_Galaxy (Favian Fernandes and Kushal Samantri) for WeMakeDevs Night Shift. Our product is autonomous overnight incident intelligence and safe repair on our controlled NightMart e-commerce app. Preserve the original vision: detect partial and global outages, correlate scoped internal evidence and external complaints, investigate and reproduce defects, delegate code changes to Tirion, independently verify tests and SonarQube, escalate unsafe or uncertain work, retain durable incident memory, recover through Omega checkpoints, and deliver an honest morning dashboard and FRIDAY-inspired voice briefing/Q&A. Urgent alerts are optional.

We work in parallel. Respect assigned ownership and shared data/interface contracts. Do not redesign everything, add unjustified frameworks, invent decisions, overwrite another teammate's work or pretend endpoints exist. Inspect the actual repo, versioned contract and docs first. Separate confirmed direction, official requirements, proposals and unknowns. For decisions affecting shared interfaces, state the precise question and recommendation.

Mandatory: build meaningfully with Tirion; use Omega for real agent teamwork, scheduling and durable recovery; pass SonarQube Cloud main gate; capture a genuine six-hour minimum timestamped run and actual pull-the-plug restart proof; create a demo no longer than three minutes, README and feedback. Keep changes inside authorized repos. Never fabricate tests, metrics, gate, duration, production outcome or crash proof. Preserve evidence and human approval boundaries.

Work in small implementable tasks. For each deliverable provide purpose, files/commands, inputs/outputs, dependencies, actual tests and observed results, limitations and next integration step. Prefer deterministic verification and simple architecture. Consult current official docs for uncertain commands/APIs. If you cannot verify something, say so.

### Additional instruction for Favian's AI

Focus on Omega scheduling/checkpoints, monitoring, incident intelligence, scope/confidence, evidence correlation, store, dashboard, morning report and voice. Ask for NightMart and worker contracts before binding them. Provide fixture-driven integration tests and avoid creating a competing NightMart app.

### Additional instruction for Kushal's AI

Focus on NightMart, controlled defects, baseline, Playwright, deterministic reproduction, Tirion delegation, isolated Git changes, actual tests, CI and SonarQube. Return machine-readable reproduction/repair/verification outcomes compatible with shared contract. Do not create a replacement agent product or dashboard.

### AI-to-AI and teammate handoff template

- Work item and owner:
- Branch/commit and files changed:
- Agreed interface/schema version:
- Actual commands executed and observed results:
- Evidence paths, logs, traces, candidate revision, gate state:
- Pending or failed work:
- Assumptions or decisions requiring teammate approval:
- Next integration step and reproducible command:

## 20. Decisions to settle first

| Decision | Current status |
| --- | --- |
| Product name | Open; use working label until agreed. |
| First defect/cohort | Localized checkout proposed; exact trigger and control open. |
| Repo names, owner, URLs | Two repositories proposed; confirm primary submission/access. |
| Stack/versions | Earlier Node/TS, Express, React/Vite, SQLite, Playwright, Vitest suggestions; confirm. |
| Model provider, quota | Open; verify credentials, budget and compatibility. |
| Durable store/API | Proposed contract here; agree exact schema version and source. |
| SonarQube branch/PR checks | Confirm behavior and required main gate; never presume pass. |
| Notification/voice | Optional Discord/LiveKit; confirm after core stability. |
| Cadence, retry bounds and escalation | Proposed policy; agree values. |
| Run host and schedule | Select stable host with persistence and buffer. |

At writing, there is no verified completed build, successful six-hour run, passing gate, crash recovery proof, measured production impact, final brand or repository URL in the recovered record.

## 21. Sources and status

S1. Saved Night Shift event-page transcription, Pasted text(20261218-070135).txt, 18 December 2026, Challenge, Prizes, Get started, Judging and Sponsors. Contains official requirements, dates, setup references and judging as captured. Recheck live event resources for updates.

S2. Face_Galaxy - Night Shift Master Handover.docx, version 1.0, 18 December 2026, sections 1-9. Records selected concept, feature direction, ownership, test app, architecture and planned proof.

S3. Recovered prior Night Shift project and workspace discussion, 18 December 2026. Confirms incident-intelligence combination, partial outages, external signals, FRIDAY-style voice, NightMart, suggested technology and role split. The complete original transcript and earlier specific research URLs were unavailable. Detailed contracts, acceptance tests, examples, policies and implementation priorities in version 2.0 are proposals to coordinate work, not previously confirmed implementation decisions.

Keep the latest specification in version control or share it with both teammates. The Markdown companion contains the same content for AI conversations.
