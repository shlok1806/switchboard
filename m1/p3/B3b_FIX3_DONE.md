# B3b fix 3 (R21)

- Fixed facade inventory omission: five concrete Host/reservation examples added, all assertions preserved (`worker/test/managed-facade.test.ts:36`).
- Investigated all five Worker timeouts: clustered ~31-second stalls across unrelated tests/setup; manager reports isolated passes. No B3b production cause found; probable load flakes, full rerun still required.
- Traced terminal keyboard release and librarian second wake against 0bfb31f. CLI source is unchanged; relevant Channel paths add no managed await/RPC to unlinked traffic. Precise e2e causes remain unconfirmed.
- Older paired evidence shows intermittency, but does not prove these exact two failures pre-existing. No flake exemption or gate pass claimed.
- Worker typecheck and lint passed; git diff check passed.
- Targeted Worker and CLI Vitest commands both failed at startup with shared node_modules/.vite-temp EROFS; zero runtime tests executed.
- Detailed failure-to-source evidence and exact commands: P3_IMPLEMENTATION_NOTES.md, “B3b fix 3”.
- No production, baseline-test, pinned R16, assertion, timeout or configuration changes; incompatible expectations: none.
- Manager full gate/repeated-run confirmation and conditional fresh Gemini B3 review remain pending. If gate fails, STOP per R21; no further fix round. No B4 work started.
