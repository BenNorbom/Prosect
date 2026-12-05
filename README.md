# Prosect

A free app for anyone learning human anatomy, by **seeing and labeling it in 3D**, not by flashcards. Desktop apps for Windows and Mac, and an iPhone Home Screen app ([mobile/](mobile/README.md)). Download: **https://bennorbom.github.io/anatomy/**

*Prosect was called AnatomyViz until v1.3.1. Internal names that saved progress depends on keep the old name: the progress folder (`AnatomyViz`), the app ID (`com.anatomyviz.app`), browser storage keys (`anatomyviz.*`) and the synced gist's file name.*

It covers bones, muscles, organs, arteries, veins, the brain, ventricles and spinal cord, cartilage and ligaments, and the peripheral and cranial nerves (see **Known gaps**).

- **Explore:** rotate the whole body and switch body systems on and off (bones and muscles load at start; the other systems load the first time you show them). The mouse wheel or a touchpad pinch zooms toward whatever is under the pointer. Click any structure to identify it, then hide it, isolate it or use X-ray to peel layers. You can add your own notes, and a "Report an error" button opens a GitHub issue.
- **Guided lessons** follow a typical gross anatomy course (back, upper limb, thorax, abdomen, pelvis, lower limb, head & neck, then neuroanatomy), and can also be browsed by kind of structure. Each lesson teaches one kind of structure (bones, muscles, vessels, organs, nerves or connective tissue), never a mix. Nerve lessons cover the brachial plexus (roots, trunks, divisions, the posterior cord and every major branch), the lumbar and sacral plexuses, the nerves of the leg and foot, cranial nerves III–XII with the trigeminal branches, and the spinal cord, nerve roots and sympathetic trunk. Organ, vessel and brain lessons show the skeleton see-through for context:
  - **Build-up:** the region is assembled on the skeleton one structure at a time, deepest muscle first (depth is measured from the 3D model). As each muscle fades in, its origin bones glow green and its insertion bones purple. Whatever covers the structure being taught or asked about, seen from the camera, turns see-through for that step (attachment bones keep their colour), so the lit structure is always visible. Bones are described relative to their neighbours ("the scaphoid lies lateral to the lunate"), computed from the model in anatomical position.
  - **Quick checks** every couple of structures (find it, name it, which nerve, origin, insertion), sometimes reaching back to earlier structures for spaced retrieval. After each answer the right structure turns green; a wrong click, or a typed name that belongs to another structure, turns that one red (`e2e/guided.spec.ts` checks this, including that no colour carries over to the next question).
  - **Look-alike contrasts** (teres major/minor, ECRL/ECRB, scaphoid/lunate…) side by side, then a discrimination check.
  - **Mastery quiz:** after the last structure, a shuffled quiz on all of them that keeps going until you get 10 right in a row and every structure's latest answer is right. A missed structure comes back after one other question. Small lessons ask for at most twice their size (at least 3). The streak can be set to 5, 10, 15 or 20 in Settings. Completing the quiz is what completes a lesson; Practice and Dissect on their own don't.
  - **Dissection finale:** name the outermost structure to peel it away, layer by layer. Also available on its own as **Dissect**.
  - Optional pin-labeling round. A structure only gets a pin where it can be marked unmistakably: the pin sits in the middle of a broad visible patch, thin structures get a leader line to a dot, dots keep well apart and away from the screen edges, and patches seen only through a gap (a muscle glimpsed between ribs) are skipped. Long thin vessels and nerves are pinned from a closer view of part of the region. Leader dots sit where at least 3 px of the structure shows all round them, never at the narrow end of a strip. The few nerve lessons made only of fine branches in a dense bundle (other branches of the brachial plexus, lumbar plexus, sacral plexus, nerves of the leg, spinal nerve roots) skip the round rather than show pins you can't read. `e2e/pins.spec.ts` checks every lesson from the outside with rays and saves screenshots, and `e2e/glow.spec.ts` checks that every structure being taught or asked about is lit and visible. **Practice only** gives a fast mixed drill.
- **Where names come from:** unfamiliar words are explained from their Latin and Greek roots ("interosseous": *inter* "between" + *os* "bone"), in lessons and Explore (`src/shared/wordOrigins.ts`). Disputed etymologies are marked as disputed.
- **Key facts** for every taught muscle (origin, insertion, action, innervation) and every taught organ, vessel, nerve and brain structure (location, key relations, origin or drainage, blood supply, function). Facts are cross-checked against an independent source; every disagreement or gap is reviewed by hand and logged in `src/shared/factReview.ts`, and tests block any unreviewed fact. Drills include "which nerve supplies the highlighted muscle?" and "what does this vessel arise from / drain into?" questions.
- **Practice:** daily review uses spaced repetition (FSRS), graded automatically from whether you were right and how fast you answered. You can also drill any lesson or region.
- **Home:** items due, mastery by region, and a countdown to your goal date (optional, set in Settings: an exam, a course start…).
- **Accounts:** the app opens on a sign-in screen: sign in, or create a free account with an email and password. Your progress then follows you to any computer or phone you sign in on. Several people can share one device: signing out saves your study to your account and clears the device for the next person. (Builds without a Supabase project configured, such as local development and the automated tests, skip the sign-in screen.)

Skin, hair and genital or sexual organs are intentionally not included. The bladder, rectum and ureters are included.

## Known gaps

These are not in BodyParts3D or Z-Anatomy (or could not be placed accurately), so they are not modelled; nothing is hand-drawn. The app says so where relevant:

- The phrenic nerve and the branches of the cervical plexus.
- The lateral and medial cords of the brachial plexus as separate structures. Z-Anatomy also draws the posterior divisions of the superior and middle trunks on top of each other, so those two are left out.
- Pleura, pericardium, peritoneum (other than the mesenteries), thyroid gland, lymph nodes and lymphatics.
- Some vessels and bowel segments that BodyParts3D does not separate (for example the external carotid artery, deep femoral artery, cecum and sigmoid colon).

## Install

- **Windows 10/11:** download `Prosect-Setup-x.y.z.exe` from [Releases](https://github.com/BenNorbom/Prosect/releases/latest) and run it. The installer is unsigned, so SmartScreen may warn on first run: click **More info → Run anyway**.
- **Mac (macOS 11+, Apple Silicon and Intel):** download `Prosect-x.y.z-universal.dmg`, open it and drag Prosect to Applications. The app is not signed with an Apple Developer ID, so the first time you open it macOS says it can't verify it: click **Done**, then **System Settings → Privacy & Security → Open Anyway**. If macOS says the app "is damaged", run `xattr -cr /Applications/Prosect.app` in Terminal and open it again.
- **iPhone and iPad:** open https://bennorbom.github.io/Prosect/ in Safari → Share → **Add to Home Screen**, then open Prosect from the Home Screen. On iPhone and iPad it runs only as a Home Screen app; opened in Safari it shows these steps instead ([mobile/](mobile/README.md)).

## Updates and progress

- **Windows** updates itself from GitHub Releases: new versions download in the background and a banner offers **Restart to update** (or it installs when you quit).
- **Mac** checks for new versions and shows a **Download** banner (macOS only lets Apple-signed apps replace themselves); install the new version over the old one.
- **iPhone** updates the next time it opens with a connection.

Progress is saved first and never touched by updates. Desktop progress is in `%APPDATA%\AnatomyViz\progress.json` (Windows) or `~/Library/Application Support/AnatomyViz/progress.json` (Mac), with daily backups in `backups`. You can also export and import progress from Settings.

## Releasing

Bump `version` in `package.json`, commit, and push a tag `vX.Y.Z`. The **Release** workflow (`.github/workflows/windows-release.yml`) tests, builds the Windows installer and the universal Mac app, attaches both to one draft release and publishes it once every file is there. Run it by hand on a branch to build both without releasing (the installers are attached to the run).

## Accounts

Sign-in uses [Supabase](https://supabase.com) Auth (email + password); each user's progress is one row in a `progress` table that only they can read or write (Row Level Security). The app talks to it with plain `fetch` (`src/renderer/src/state/account.ts`); syncing and merging work as for the GitHub-token sync (`src/renderer/src/state/sync.ts`).

- **Sign in** merges the account's progress with the device's. If the device has study that belongs to no account and the account already has progress, the app asks whether to add it to the account or leave it out. Progress belonging to a *different* account is never copied in.
- **Sign out** uploads the latest study first (and warns if it can't), then clears the device and shows the sign-in screen. The desktop app's daily backups (the progress folder's `backups`) are not cleared.
- **Forgot password** emails a link that opens the web app, where the user chooses a new password (works whichever device they read the email on). **Change password** and **Delete account** are in the Account card. Deleting removes the account and its synced progress; the device keeps its copy.
- Two devices saving at the same moment cannot overwrite each other: each write only succeeds if the row is still at the revision it read; otherwise the device re-reads, merges and retries.
- Signing in to an account turns off GitHub-token sync on that device. (The token method from before accounts is still in the code, but since everyone now signs in, it only matters for builds without accounts.)

### One-time setup

Accounts are off until the app is built with a Supabase project's URL and public key.

1. Create a project at [supabase.com](https://supabase.com) (the free tier is enough).
2. **SQL Editor → New query:** paste [`supabase/schema.sql`](supabase/schema.sql) and **Run**.
3. **Authentication → URL Configuration:** set **Site URL** to `https://bennorbom.github.io/Prosect/` and add the same address under **Redirect URLs**. Sign-up confirmation and password-reset emails link there. The old address, `https://bennorbom.github.io/AnatomyViz/`, forwards such links to the new one.
4. **Authentication → Sign In / Providers → Email:** keep **Confirm email** on. Supabase's built-in email sender is only for testing (a few emails an hour); before inviting other people, add your own SMTP server under **Authentication → Emails → SMTP Settings**.
5. **Project Settings → API:** copy the **Project URL** and the **anon public** key (never the `service_role` key) into this repo's **Settings → Secrets and variables → Actions → Variables** as `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
6. Re-run **iPhone app (GitHub Pages)** (Actions tab → Run workflow) and release a new version. All builds pick up the variables.

For local development, copy `.env.example` to `.env.local` and fill in the same two values.

## Accuracy safeguards

- **Labels come from data.** Every label comes from the FMA name stored with its 3D mesh. Nothing is placed by hand.
- **Orientation and sides are checked.** The build fails unless:
  - Every paired structure has patient-left on +X.
  - The heart and kidney landmarks confirm the global left/right convention.
  - Organs and vessels are where they belong: liver right, spleen and stomach left, heart ventricles left of the midline, right atrium to the right of and in front of the left atrium, inferior vena cava right of the aorta, trachea in front of the esophagus, middle lobe in the right lung, bladder below the kidneys, cerebellum posterior to the frontal lobe and inferior to the corpus callosum.
  - Skull, sternum, patella and heel are in their expected positions.
- **Source errors are fixed and logged.** Four left/right labels in the source data were corrected from geometry. Each is listed in `pipeline/out/report.txt`.
- **Asymmetric structures keep their side.** Unpaired organs and vessels whose left and right versions are not mirror images (for example the lung lobes, renal veins and brachiocephalic veins) are taught as separately named structures, and typed answers must give the right side.
- **Gap-fill structures are measured.** Muscles and the lung lobes missing from BodyParts3D 4.0 are imported from 3.0 and warped into the 4.0 body. The warp's error is measured with leave-one-out validation, and any structure above 12 mm local error is refused. A build check confirms each imported mesh actually lands at its warped position. In the app, these structures are labelled with their source.
- **Nerves are measured and checked against textbook relations.** Nerves and the spinal cord come from Z-Anatomy and are warped into the body using matching bones:
  - Validation: leave-one-out error has a median of about 3 mm.
  - Each nerve's error is checked along its whole length, and any nerve over 12 mm is refused.
  - The build fails unless these relations hold on both sides: the ulnar nerve is medial to the median nerve in the forearm, the radial nerve is posterior to it in the arm, the ulnar nerve is behind the distal humerus and the median nerve in front of it, the sciatic nerve is posterior to the femur, the femoral nerve is anterior to the sciatic nerve, the tibial nerve is posterior to the tibia, and the deep fibular nerve is anterior to the tibial nerve.
  - The spinal cord must lie inside the T6 vertebra at the midline.
- **Exclusions are tested.** Tests confirm that nothing excluded ships and that every lesson structure exists.
- **Progress is safe across updates.** Structure and lesson IDs never change; a test checks that every ID shipped in earlier versions still exists. When small lessons were combined (v1.3.0, so that every lesson teaches at least 5 new structures), the combined lessons got new IDs and the old ones were kept as retired lessons: a combined lesson counts as complete if all of its earlier parts were completed, and structures from completed retired lessons stay in your reviews. Tests check that no structure was dropped and that a combined lesson teaches nothing its parts did not. In v1.4.0 lessons that mixed kinds of structure were split the same way. Completion is tracked per structure: a new lesson counts as complete once every structure in it was taught by a completed earlier lesson it replaces (following retired lessons back), which works for both combined and split lessons. Five structures per lesson is a goal, not a rule: small single-kind lessons are listed in `tests/content.test.ts`.

## Development

```
npm install
npm run dev             # run the app
npm test                # unit + content tests
npm run e2e             # Playwright end-to-end tests (drives the real Electron app)
npm run build:models    # rebuild 3D assets (needs BodyParts3D downloads in pipeline/.cache/bp3d)
npm run dist            # build the Windows installer into dist/
```

See [ATTRIBUTION.md](ATTRIBUTION.md) for data licenses.
