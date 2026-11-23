# MCP ABAP ADT - Development Guide

## DCL tools + DeletePackage exposed + the "born locked" create bug (2026-08-22, DM2, VALIDATED LIVE)

Two gaps the user reported ("no DCL tool, no package delete tool"), plus three defects found while
regression-testing the fixes. Build clean; unit 31 suites / 307 tests; new live suites 4/4 (DCL),
2/2 (package delete), 3/3 (delete verification). Tools 339 -> 346.

**Package delete: the code already existed, only the REGISTRATION was missing.** `DeletePackageLow`
(`src/handlers/package/low/handleDeletePackage.ts`) already used `deletePackageWithMessages`, but it was
registered ONLY in the low group -- and the RAP lab runs `--exposition=readonly,high`, so there was no
way to delete a package at all. That is how the orphaned `ZMCP_BLD_PKG_*` packages accumulated. New high
`handleDeletePackage` + registration, with the post-delete existence verification the other high
`Delete*` handlers have. **VALIDATED LIVE:** `$MCP_DEL_ITEST` create -> delete -> GetPackage "not found";
and a NON-EMPTY package correctly fails with SAP's own `[E] Package contains 1 object`. Unchanged
constraint: ADT still cannot delete a TADIR/TDEVC-less orphan -- that needs SE21.

**DCL (access control, DCLS/DL) -- 6 new tools, fully in-repo.** Live `/sap/bc/adt/discovery` on DM2
advertises `/sap/bc/adt/acm/dcl/sources` with `app:accept = application/vnd.sap.adt.dclSource+xml`
(SINGULAR, and the only accepted type), properties template
`{object_name}{?corrNr,lockHandle,version,accessMode,_action}`, source template
`{object_name}/source/main{?corrNr,lockHandle,version}`, plus
`/acm/dcl/validation{?objname,packagename,description}`. `buildActivationUri` already knew `DCLS/DL`.
The dep DOES ship `core/accessControl` with full CRUD, and it is NOT used, because it carries all three
bugs of the previous round: `create.js` interpolates the description UNESCAPED (the CreateFunctionGroup
#20 root cause), `delete.js` spreads the response then OVERWRITES `data` with a hardcoded
`{success:true}` (the `deleteStructure` defect verbatim), and `activation.js` decides success as
`activationExecuted && checkExecuted` while DISCARDING the messages. New `src/lib/accessControlXml.ts`
+ `src/handlers/access_control/{high,low,readonly}` build on adtObjectOps / adtMessages / adtDeletion
instead. `access_control: 30` added to `ABAP_NAME_MAX_LENGTH`. **VALIDATED LIVE (4/4):** create with a
description containing `& " <` succeeds (escaping), the role is read back STRAIGHT FROM ADT
(`define role`, `grant select on`, `version="active"`), an update is visible in ADT, a grant on a
nonexistent entity is reported as a FAILURE (`[E] ZMCP_NO_SUCH_ENTITY_AT_ALL is no valid CDS entity`)
rather than as success, and the delete is verified gone. NOTE the test builds its own throwaway CDS view:
a DCL attaches an authorization check to the entity it grants on, so pointing one at a shared fixture
would silently change what every other test may read.

**PREVIOUS ROUND UNDER-REPORTED: I said "14 low Activate*" but there were 16.** `ActivateXslt` and
`ActivateLockObject` (the object types added in the MSAG/ENQU/XSLT round) still used
`activated && checked`. Both now use `evaluateActivation`. Likewise the post-delete verification sweep
missed `handleDeleteXslt` / `handleDeleteLockObject` / `handleDeleteMessageClass` /
`handleDeleteServiceBinding` -- all four now verify. (Deliberately still NOT verified: the 4
`DeleteLocal*` class-include handlers, which clear an include's source rather than delete an object,
and DeleteTransport / the 2 unit-test deletes.)

**ROOT-CAUSED: `Create*` objects are BORN LOCKED -- `setSessionMode('stateless')` is not enough.**
Found because the new MSAG delete-verification test failed at the LOCK step. `setSessionMode` only
OMITS the stateful header; it does NOT terminate a server session an earlier stateful op left alive on
the shared connection, so the create lands in that session and the new object holds an implicit EDIT
LOCK -- every later lock then fails `403 "<user> is currently editing <object>"`. **Proven by an A/B
probe on DM2:** with a lingering stateful session, control (setSessionMode alone) -> the fresh message
class is already locked; treatment (`withExplicitStatelessHeader`, the proven P4 remedy) -> not locked.
Fixed in all 5 creates using that idiom (access_control, lockobject, messageclass, tabletype, xslt):
the POST is now wrapped in `withExplicitStatelessHeader` restored in a `finally`. **VALIDATED LIVE:**
MSAG create -> delete back-to-back now works (it did not before). This is also the explanation for the
MSAG orphans that had been sitting in `$TMP` since earlier rounds (`ZMCP_MTXA/B/D/E`, `ZMCP_PL2`,
`ZMCP_TEST_MSG`, `ZMCP_TSTMSG2`) -- all 7 were deleted cleanly this round once their locks had expired,
which also confirms these enqueues DO time out on their own.

**Also learned (live):** an ADT LOCK on a message class that does NOT exist SUCCEEDS (it takes an
enqueue on the name), and a lock refusal on this endpoint reports `使用者 X 当前编辑` even for a name that
never existed -- so `lockAdt`'s "locked by an existing edit session" wording can point at the wrong
cause for MSAG. Not fixed; recorded.

**PROCESS MISTAKE TO NOT REPEAT: `--testPathIgnorePatterns integration` REPLACES the config's ignore
list**, which includes `__tests__/admin/`. Running that let the **shared:teardown** suite execute
against DM2 and delete shared fixtures (`Z_MCP_BLD_SHR_FM`, `ZMCP_BLD_CLSUT_L1`, `ZMCP_SHR_C_ROOT`).
Restored with two `npm run shared:setup` runs (the first left 2 failures purely from ordering -- the
SRVD source is written before `ZMCP_SHR_C_ROOT` is active; the second run resolves it): final state
23 objects, 0 failed, group activation OK, unit-test include repopulated. **Always pass BOTH patterns:**
`npx jest --testPathIgnorePatterns='integration' --testPathIgnorePatterns='__tests__/admin/'`.

**Left on DM2 needing no action but worth knowing:** 4 `$TMP` message classes from this round's
diagnosis (`ZMCP_DELVER_MSG`, `ZMCP_LOCKPROBE_M`, `ZMCP_POISON_M1`, `ZMCP_CONTROL_M1`) were created
BEFORE the born-locked fix and so are still locked; like the 7 older ones they will become deletable
once the enqueue expires. Nothing else was left behind.


## SD1 issue-list round: the "silent false success" family + TTYP tools (2026-08-21, DM2, VALIDATED LIVE)

Worked a 22-item issue list from DDIC/function-module testing on SD1/120. NOTE: the list referenced
7 commits (79cd449, dd03157, 500b37f, 6b0ccf7, 6f1f910, …) made in a DIFFERENT local clone and never
pushed — none of them exist here, so ALL items were unfixed in this repo and were implemented from
scratch. Build clean; unit 29 suites / 293 tests; new TTYP integration suite 3/3 green on DM2.

**ROOT CAUSE of the P0 cluster (#3 #8 #9 #10): ADT answers HTTP 200 while REFUSING an operation, and
the refusal lives only in the response messages.** Three shared modules now own that judgement:
- `src/lib/adtMessages.ts` — `classifyAdtMessages` / `evaluateActivation` / `describeActivation`.
  Success = NO error-level message. Deliberately NOT `activated && checked`: those flags say the
  activation RUN executed, and SAP reports `activationExecuted="true"` even for objects it rejected.
  An already-active no-op (activated:false + zero messages) still counts as success.
- `src/lib/adtDeletion.ts` — generalized from packageDelete: `deleteAdtObjectWithMessages` (relays
  every `del:message`), `adtObjectExists`, `describeFailedDeletion` (GROUND TRUTH: asks the system
  whether the object is really gone). `packageDelete.ts` now delegates here.
- `adtObjectOps`: `activateAndEvaluate`, `activateOrThrow`, `evaluateActivationResponse` (parses the
  raw response the dep's `activate()` returns but never reads).

**What each dep bug was.** `activateObjectInSession` POSTs and never parses → 22 handlers reported
`activated: <the caller's own activate flag>`. `deleteStructure` SPREADS the real response then
OVERWRITES `data` with a hardcoded `{success:true,message:"… deleted successfully"}` → SAP's
isDeleted/messages were unreachable. `AdtStructure.check(config)` accepts a ddlCode and passes
`undefined` as the source → the pre-update check always ran on the STORED version, so a broken
inactive object could never be repaired by an update (#12; fixed by `runObjectCheckRun(..., source)`).

**Fixed across the tree:** 14 low `Activate*` handlers (`activated && checked` → message-based), 22
`Create*`/`Update*` activation sites in 4 mechanism groups, 14 `Delete*` handlers (post-delete
existence verification), `handleActivateObjects`.

**NEW: table type (TTYP) tools** — `CreateTableType` / `DeleteTableType` (+ compact TABLE_TYPE,
`table_type: 30` in ABAP_NAME_MAX_LENGTH, `TTYP/DA` in buildActivationUri). Tools 337 → 339.
`src/lib/tableTypeXml.ts` does read-modify-write like domainXml (the dep's regex patch cannot INSERT
the missing rowType subtree). **Four things only a live system could have told us, all probed on DM2:**
1. the collection accepts ONLY the SINGULAR `application/vnd.sap.adt.tabletype.v1+xml`; the dep's
   `ACCEPT_TABLE_TYPE` lists only PLURAL `tabletypes.v2/v1` → 415 on write, 406 on read;
2. a bare-created table type comes back from GET with **no `adtcore:description`**, and the PUT then
   fails 400 "missing description" — so the write must always supply one;
3. the write schema requires the FULL rowType sequence (typeKind, typeName, builtInType, rangeType)
   even for `dictionaryType`;
4. **`suppressBooleanAttributes` (fast-xml-parser XMLBuilder default TRUE) rewrote
   `ttyp:isVisible="true"` into a valueless `ttyp:isVisible`** → SAP: `400 ExceptionInvalidData
   "System expected end of element … tableType"`. Same BUILDER_OPTIONS were in **domainXml.ts**, so
   that latent corruption is fixed there too. Both now set `suppressBooleanAttributes: false`.

**#20 CreateFunctionGroup 400 — ROOT CAUSE REPRODUCED on DM2.** The dep builds the create payload with
the comment "no escaping (same as old working code)", so a description containing an XML metacharacter
yields a malformed document: `CreateFunctionGroup description='Probe B: A & B "quoted" <tag>'` fails
with exactly the reported `Bad request: Data is invalid and could not be converted`, while plain AND
purely-Chinese descriptions succeed. New `src/lib/functionGroupCreate.ts` escapes every value, falls
back through the v3/v2/v1 media types on a 4xx (the dep pins v3 while sending a v1/v2-shaped body) and
always surfaces SAP's response body. SD1 itself was NOT reachable from here, so whether that system had
a second cause is still open — the error text now carries SAP's own words for the next attempt.

**Other fixes.** #4 `ddlFieldType` now honours `data_element → structure_ref → table_ref → data_type`
(the reference params were in the schema and never read, so `table_ref` silently became `abap.char(1)`
AND activated); `domain` is rejected outright rather than degraded. #5 `table_type: 30`. #6 the three
misleading field descriptions. #7 `.gitignore` widened to `tests/test-config.yaml.*` +
`!…template` (a `.LOCAL-HELD` copy was not ignored). #11 a 400 from UpdateFunctionModule no longer
blames the transport request: it leads with the `*"` signature-area hint and keeps the ADT body. #13
every `Update*` `activate` default is now documented (defaults NOT flipped — that would silently change
behaviour for existing callers, the very failure mode this list is about; 11 default true, 4 default
false). #14 CreateTable/CreateView descriptions say they create an EMPTY shell and that CreateView
cannot make a classic DDIC view. #15 GetWhereUsed accepts `table_type`/`ttyp`/`ttyp/da` (only
`ttyp/df` was mapped, while the live code is TTYP/DA) plus 10 more types. #18 `DeleteObjectLow`
registered (documented but absent from tools/list; verified 116 → 117 low tools) and its bogus
`ttyp/st`→structure alias replaced by `tabl/ds` + a real table-type case. #19 `GetTransaction` is
implemented via TSTC/TSTCT through the Data Preview — NOTE the Data Preview REJECTS the SPRAS column
(`SELECT spras`, `WHERE spras='E'` and `='EN'` all 400 while the same query without it works), so the
text language cannot be constrained and the response says so. #21 SearchObject/GetView/
GetFunctionModule parameter gotchas documented. #16 the masterLanguage mechanism is already consistent
(header and payload both from SAP_LANGUAGE, default EN) — documented that MCP-created objects therefore
differ from SE11-created ones and how to align. #17 systemContext stays a known limitation.

**FOUND WHILE REGRESSION-TESTING — Unlock* refused to unlock without a session_id and LEAKED the SAP
edit lock.** All 12 `Unlock*Low` handlers gated on `!session_id`, but the unlock call is
`client.getX().unlock({name}, lock_handle)` — session_id was used only by that gate, a log line, the
echoed response, and `restoreSessionInConnection` (already guarded by `if (session_state)`). The BDEF
low integration test passes `session_id: ''`, so its `finally` unlock ALWAYS failed, only WARNED, and
left the object locked; a later run then died with `User SHILI.MA is currently editing
ZMCP_SHR_I_BDFL`. Exactly this round's theme, in the harness. Now: name + lock_handle required,
session_id required only alongside session_state. Regression test:
`src/__tests__/unit/unlockSessionGate.test.ts`. NOTE the lock leaked BEFORE the fix does not clear
itself — `ZMCP_SHR_I_BDFL` needs SM12 cleanup (or session expiry) before that suite passes again.

**Integration regression, two full runs (DM2, ~12 min each):** 43/45 suites, 99/101 tests both times.
Neither failure is a regression: `PackageHighHandlers` is the known orphaned `ZMCP_BLD_PKG_H1` (no
TDEVC/TADIR); run 1 also failed `RuntimeProfilingAndDumps` (passes 5/5 alone — flaky, and in soft mode
its `createRunnableClass` calls the dep client directly, bypassing every handler changed here) and run 2
instead failed `BehaviorDefinitionAndImplementationLow` on the leaked lock described above.

**Kept from the round:** `src/__tests__/integration/high/tabletype/TableTypeHandlers.test.ts` asserts
the row type by reading ADT DIRECTLY (never through a handler's own report) and asserts that a
nonexistent row type FAILS — live it returns `[E] Row type … is not active or does not exist; [E] TTYP
… was not activated`, exactly the message class that used to be swallowed.

## Examples validation round: OO inheritance tree + unit-test DOC (2026-07-17, DM2, VALIDATED LIVE)

Deployed 5 more `abap-cheat-sheets` objects into ZMCP_VALIDATION / transport DM2K900865, exercising
class inheritance + multi-object dependency-ordered activation + a real RUNTIME run:
- **`ZCL_DEMO_ABAP_UNIT_DATAPROV`** (67 lines, self-contained; the DOC used by the ABAP-Unit TDF
  example) — Create→Update+activate clean.
- **Inheritance tree `ZCL_DEMO_ABAP_OO_INHERITANCE_1..4`** — mutually dependent chain (root 1 references
  subclasses 2/4 in its classrun, while 2→1, 3→2 abstract, 4→3 final). Deployed via the proven order:
  Create all 4 skeletons (CreateClass with superclass/abstract/final/create_protected params) → Update
  each source `activate:false` (all inactive) → **ActivateObjects on all 4 together** → `activated:true,
  checked:true, generated:true`, 0 errors/warnings. GetClass(active) on inheritance_4 round-tripped
  faithfully (all REDEFINITIONs, `super->` calls, abstract-method impls present).
- **RUNTIME run** — `RuntimeRunClass ZCL_DEMO_ABAP_OO_INHERITANCE_1` (implements if_oo_adt_classrun)
  executed the whole tree end-to-end: the log table shows all 4 classes' methods called, RTTI correctly
  computed is_inherited/is_redefined/is_final/visibility, `super->` chaining resolved (meth_public_3 has
  both INHERITANCE_3 and INHERITANCE_4 rows), FINAL REDEFINITION meth_protected_1 shows IS_FINAL=X, and
  `superclass=OBJECT`. Confirms deployed objects WORK at runtime, not just compile. Package now ~55 objects.

## KNOWN LIMITATION: systemContext is process-global (HTTP/SSE concurrent multi-destination) (2026-07-17)

Codex re-flagged that the per-request `resetSystemContextCache()` (added in the round-3 batch) prevents
stale carryover but NOT concurrent cross-request overwrite: `src/lib/systemContext.ts` `cached` is a
module global, and `src/lib/clients.ts` `createAdtClient()` reads it via `getSystemContext()` for
masterSystem/responsible/masterLanguage. On HTTP/SSE with two in-flight requests for DIFFERENT
destinations, request A can build its ADT client after request B reset+resolved the global, reading B's
context. **Decision: documented, not fixed** — this fork's deployment is stdio single-destination (context
resolved once at startup, no concurrency, never triggered), and the proper fix (carry the resolved
context in a request-scoped AsyncLocalStorage — `sessionContext` in utils.ts exists but only holds
sessionId/sapConfig/destination — and stop `resolveSystemContext` writing the shared global) is a
core-path refactor of `createAdtClient` (used by every handler on every transport) with real regression
surface. If HTTP/SSE multi-tenant concurrency ever becomes a real deployment: add a `systemContext`
request ALS, make `getSystemContext()` prefer `store ?? cached`, have `resolveSystemContext` return
without writing the global, and wrap each HTTP/SSE `transport.handleRequest` in `runWithSystemContext`.
Related decisions kept from prior rounds: `allowDirectSapHeaders` stays default-ON (back-compat; operators
disable via `--no-direct-sap-headers`) — Codex re-raised flipping the default; user kept it ON.

**Config/docs gap closed (Codex #3).** The round-3 options are now in YAML + docs: `yamlConfig` gained a
top-level `allow-direct-sap-headers` key (maps to `--no-direct-sap-headers` / `--allow-direct-sap-headers=true`;
CLI wins via `hasArg`), the generated template documents it + notes the env-only body limits, README has an
HTTP/SSE-options table (direct-headers, `MCP_HTTP_BODY_LIMIT`, `MCP_SSE_BODY_LIMIT`, `--browser`), and the
help text lists the body-limit env vars. Body limits stay env-only by design (no CLI/YAML plumbing — niche
knob; adding a flag chain wasn't worth it). Unit tests cover the YAML→arg mapping incl. CLI-precedence.

## RuntimeProfiling (trace size-violation) + Package delete (orphaned pkg) — both environment (2026-07-17, DM2)

Deep-dive of the last two integration failures; both are environment/data conditions, NOT product bugs.

**RuntimeProfiling (1) — FIXED (test tolerance).** The class-profiling test runs with aggressive trace
flags (`all_procedural_units + sql_trace + all_db_events`); the resulting trace exceeds DM2's max
trace-file size, so SAP marks it state `S` = "Size violation" and its hitlist is UNREADABLE —
`RuntimeGetProfilerTraceData` then throws `AdtFailed / SY 530` ("An exception was raised"). Confirmed
live via `RuntimeListProfilerTraceFiles` (existing MCP_RUNTIME_* traces all show `trc:state = S / Size
violation`) + a direct read that reproduces the AdtFailed. The handler is CORRECT — it faithfully
surfaces SAP's exception; the trace itself is unreadable. The program case already tolerates an
unresolved trace; the class case hard-asserted the read. Fix: the class case now skips the read/analyze
assertions with a warning when `traceData.isError` (mirroring the program-case skip) — the run itself
(trace_id returned) is still verified. Suite green 5/5.

**Package delete high (1) — environment (orphaned package), NOT fixed.** `PackageHighHandlers` fails
because its cleanup `DeletePackageLow` can't delete `ZMCP_BLD_PKG_H1`, so the next run's `CreatePackage`
existence-gate fast-fails "already exists". Raw `/sap/bc/adt/deletion/delete` (correct media type
`application/vnd.sap.adt.deletion.request.v1+xml`) returns `isDeleted=false` with SAP messages:
`包 … 没有 TDEVC 记录` / `没有对象目录条目 (TADIR)` / `Resource DEVC ZMCP_BLD_PKG_H1 does not exist`. So the
package is in a HALF-CREATED/orphaned state — visible to GetPackage + CreatePackage-validation, but with
NO TDEVC/TADIR records, so SAP refuses deletion ("does not exist"). ADT cannot delete a TADIR-less
package; it needs **SAP-side manual cleanup** (SE21 / a package-delete report) of `ZMCP_BLD_PKG_H1` (and
likely `ZMCP_BLD_PKG_L1`). NOT reproduced by creating a fresh package (avoided, to not add more orphans).
**Follow-up (a) — DONE (in-repo delete bypass relays SAP's real messages).** `handleDeletePackage` used
the dep's `getPackage().delete()`, which reads `del:message.del:text` as a SINGLE message and so
collapses SAP's message ARRAY into a generic "Deletion failed". New `src/lib/packageDelete.ts`
(`buildPackageDeletionXml` / `parsePackageDeletionResult` / `deletePackageWithMessages`) POSTs the same
deletionRequest to `/sap/bc/adt/deletion/delete` (media type
`application/vnd.sap.adt.deletion.request.v1+xml`) and relays EVERY `del:message` (coerced to an array).
The handler now returns e.g. `Failed to delete package ZMCP_BLD_PKG_H1: [E] …没有 TDEVC 记录; [E]
…TADIR…; [E] Resource DEVC … does not exist` instead of "Deletion failed". Unit test
`packageDeletionParser.test.ts` (real orphan multi-message XML + success + body builder); HTTP-error
branch (404/423/400) unchanged. **Verified LIVE via dist probe** against the orphaned ZMCP_BLD_PKG_H1 —
all 3 messages surfaced. **Follow-up (b) still open:** whether the parented CreatePackage path can leave a
TADIR-less package on some systems (would be a real create bug) — needs a controlled repro on a
disposable package.

## SearchSource 4 integration failures = scan_package config mismatch (NOT a product bug) (2026-07-17, DM2)

The 4 long-standing SearchSource failures were exactly the 4 cases that assert `results.length > 0`
(finds-substring, mask incl-subpkg true/false, mixed[pkg,mask]); the other 7 tolerate empty results and
passed. Root cause: `search_source_readonly.params.scan_package` was `ZADT_BLD_PKG03` (the template
default) but the seeded fixtures — FM `Z_MCP_BLD_SHR_FM` with the `Echo:`/`iv_input`/`ev_output` markers —
live in `shared_dependencies.package` = `ZMCP_SHARED`. Scanning the wrong package → 0 hits → the 4
assertions fail. **SearchSource itself is correct**: a live `SearchSource query="Echo:" packages=["ZMCP_SHARED"]`
returns the FM hit (scanned 1 pkg / 3 objects). Fixes: (a) local test-config scan_package → ZMCP_SHARED;
(b) the test now resolves scan_package from params but FALLS BACK to `getSharedDependenciesConfig().package`
(not a hardcoded literal), so a user who only sets the shared package still gets hits; (c) template
`scan_package: ""` (auto-use shared package) with a comment warning that a mismatch yields zero hits. All
11 SearchSource tests pass. No product code changed.

## ABAP Unit run returned EMPTY results — missing <options> (2026-07-17, DM2, VALIDATED LIVE)

Post-restart live check of the shipped 1.25.0 `RunUnitTest` found the endpoint fix (404 → /testruns)
worked but the run came back `success:true` with `test_classes:[] / 0 methods` — a SILENT empty run.
Root cause: `startUnitTestRunSync` only emitted an `<options>` block when a caller passed
risk/duration; with no options SAP has no `<testDeterminationStrategy>`/`<uriType>`, so it determines
NO tests and returns `<aunit:runResult/>` (HTTP 200, empty). Proven with a raw probe: adding the full
options block (uriType=semantic + testDeterminationStrategy sameProgram=true + testRiskLevels +
testDurations + withNavigationUri, matching the abap-adt-api reference) returns the real
program→testClass→testMethod tree. Fix: the `<options>` block is now ALWAYS emitted (risk/duration
default to all-true so every test actually runs; a caller can still narrow). Extracted
`buildUnitTestRunXml()` (exported) + regression unit test asserting the mandatory strategy/uriType/refs
are present and container classes dedupe. **Verified LIVE via dist probe:** `ZMCP_BLD_CLSUT_L1` →
1 method, passed. NOTE: 1.25.0 shipped with the empty-result bug; needs a republish.

**Two follow-ups (B1 + B2):**
- **B1 — Get*UnitTestStatus/Result descriptions.** These 5 handlers (GetUnitTest / GetUnitTestStatus /
  GetUnitTestResult high + GetClassUnitTestStatus/Result low) still poll the legacy async `/runs` run.
  In the synchronous model results come back from Run/CreateUnitTest, so the run_id lookup is vestigial
  (fails "not found" for the synthetic `sync` id). Rather than repoint (a synthetic id has no server-side
  run to poll), the tool DESCRIPTIONS now steer callers to the synchronous `result` field. Doc-only, zero
  behavior change (the integration suites treat these as non-fatal).
- **B2 — shared:setup populates the unit-test container.** `shared:setup` created/activated the container
  class (ZMCP_BLD_CLSUT_L1) but left its testclasses include EMPTY, so a fresh user's class_unit_test run
  found 0 tests. Added `setupUnitTestContainer()` (runs after group-activation): create-if-missing, then
  `getLocalTestClass().update({activateOnUpdate:true})` to populate + activate `LTC_ZMCP_BLD_CLSUT_L1`
  from the class_unit_test config (reuses the proven high-handler chain, forwards the transport).
  **Verified LIVE on DM2:** `Populated + activated test include for ZMCP_BLD_CLSUT_L1`, setup 0 failed.

## Codex review round-3: transport/server hardening (2026-07-17, build+unit only)

Six code-review findings; all real but none exercised by the stdio single-destination deployment the
RAP lab uses. Fixed the low-risk correctness/honesty ones; the two with regression/design surface were
decided by the user. Build clean (biome+tsc); unit 23 suites / 182 tests. NOT live-tested (all are
HTTP/SSE- or multi-destination-only paths; stdio behavior is unchanged).

- **systemContext cross-destination bleed (was a real latent bug).** `resolveSystemContext` caches
  masterSystem/responsible/client in a process-global; the comment CLAIMED HTTP/SSE reset it per request
  but nothing did. So on HTTP/SSE, destination B could inherit destination A's context (affecting
  transport/responsible on create/update). Fix: `BaseMcpServer.setConnectionContext` +
  `setConnectionContextFromHeaders` now call `resetSystemContextCache()` first (stdio calls these once →
  harmless no-op; HTTP/SSE per request → correct isolation).
- **`--allow-direct-sap-headers` flag (default ON = back-compat).** HTTP/SSE accept x-sap-* direct-
  connection headers by default; added a gate so a security-conscious operator can disable it
  (`--no-direct-sap-headers`, `--allow-direct-sap-headers=false`, `MCP_ALLOW_DIRECT_SAP_HEADERS=false`).
  Wired through ArgumentsParser → IServerConfig → ServerConfigManager → launcher → both servers; the
  Priority-2 header branch (and the header pass-through) is skipped when disabled → falls through to the
  default destination or a 400. Default preserved, so existing direct-header deployments are unaffected.
- **v2 auth-type honesty guard.** `parseAuthType` accepts certificate/kerberos/saml, but only basic/jwt
  are wired into the v2 connection path (others silently fell into the jwt branch with an empty token →
  confusing failure). `BaseMcpServer.setConnectionContext` now throws a clear "only basic/jwt supported"
  error for the unimplemented types.
- **`addJsonMiddleware` now implemented.** `IHttpApplication`/`RouteRegistrationOptions` documented it but
  both `registerRoutes` ignored `_options`; embedders on an external app without a JSON parser got
  `req.body === undefined`. Now honored (mounts `express.json` when opted in; standalone already mounts it
  and passes no options → no double-mount).
- **Strict `--port` parsing.** Was `parseInt` (accepted `3000abc`, silently NaN-fell-back on `abc`). Now
  `Number` + `Number.isInteger` + 1..65535, throws on invalid. Unit tests added.
- **SSE body limit.** Added `MCP_SSE_BODY_LIMIT` (falls back to `MCP_HTTP_BODY_LIMIT`, then 10mb).
- **NOT done (deliberate):** the 1295 biome warnings / noExplicitAny escalation (churn, low value — same
  call as the prior round).

## ABAP Unit RUN wrong-endpoint fix + test-include transport forwarding (2026-07-17, DM2, VALIDATED LIVE)

Fixed the two long-open **ClassUnitTest integration failures** — and in doing so found the unit-test
*run* path had NEVER worked live (CLAUDE.md always said "unit-test run NOT exercised"). Both root
causes are now fixed; both integration suites (low + high) pass live on DM2. Build clean (biome+tsc);
unit 23 suites / 176 tests.

**HIGH — adt-clients posts to the WRONG ABAP Unit run endpoint (404 on 7.56).**
`getUnitTest().create()/run()` POST to `/sap/bc/adt/abapunit/runs` (async run-ID + poll). That endpoint
**404s on S/4 7.56** (reproduced live via `RunUnitTest` against a valid, active test class). The
authoritative reference (`E:/Workspace/mcp/abap-adt-api` build/api/unittest.js) AND the dep's own
`runLegacy.js` both use `POST /sap/bc/adt/abapunit/**testruns**` with an `aunit:runConfiguration` body
that references objects by URI (`/sap/bc/adt/oo/classes/<class>`) and returns `aunit:runResult`
**synchronously** — no run ID, no polling. The dep only picks `/testruns` for BASIS < 7.50, but it is
in fact the endpoint that works on 7.56 too. **Fix (in-repo bypass, same pattern as activateAdtObjects
/ runObjectCheckRun):** new `src/lib/unitTestRun.ts` — `startUnitTestRunSync()` POSTs the
runConfiguration to `/testruns` (application/xml), `parseUnitTestRunResult()` parses the synchronous
`aunit:runResult` into `{test_classes[], total/passed/failed_methods, alerts_total, success}`,
`extractUnitTestRunId()` (Location header or synthetic `sync`). Rewired the 3 run handlers off
`getUnitTest()`: `handleRunUnitTest` + `handleCreateUnitTest` (high) + `handleRunClassUnitTests` (low)
now return the parsed results **inline** (synchronous), plus a `run_id` for shape. **CONTRACT CHANGE:**
Create/RunUnitTest no longer return an async `run_id` to poll — results come back in the same call
(`result` field). `GetUnitTest*Status/Result` still target the old async run and just warn (the tests
treat them as non-fatal); left as-is. Unit test: `src/__tests__/unit/unitTestRunParser.test.ts`
(pass/fail/empty). **Verified LIVE:** `RunUnitTest ZMCP_BLD_CLSUT_L1` → synchronous pass result; both
integration suites green.

**LOW — `UpdateClassTestClassesLow` dropped the transport (couldn't edit a transportable class's test
include).** The handler called `getLocalTestClass().update({className, testClassCode}, {lockHandle})`
with NO corrNr, so editing the CCAU (testclasses include) of a class in a transportable package failed
`Object LIMU CINC …CCAU is already locked in request <T>` (a CTS request-level object lock — exactly
the "锁" the user meant, NOT an SM12 enqueue). The dep's `updateClassTestInclude` already appends
`&corrNr=<transport>` when given one; the handler just never passed it. **Fix:** added optional
`transport_request` to `UpdateClassTestClassesLow`, forwarded as `config.transportRequest`. (High
`UpdateLocalTestClass` already had it — proven live: updating with `transport_request=DM2K900865`
succeeded where the no-transport path failed.) The low integration test now forwards
`context.transportRequest`; class_unit_test config gained a per-test `transport_request` (isolated
override — does NOT touch the global default_transport that the $TMP create tests rely on). Template
documents it (leave `""` for $TMP shared packages). The shared container `ZMCP_BLD_CLSUT_L1` (package
ZMCP_SHARED) had an EMPTY test include; populating `LTC_ZMCP_BLD_CLSUT_L1` + activating it (via
`UpdateLocalTestClass` with the transport) is what the run needs — do this in shared:setup for new
users (follow-up: shared:setup does not yet create/populate the unit-test container).

## Optimizations A/B/C: generalize stateless-validation, CreateTransport number, more existence gates (2026-07-17, DM2, VALIDATED LIVE)

Follow-on hardening after the three follow-up fixes. Build clean (biome+tsc); unit 24 suites / 174 tests.

**A — generalize the #1 stateless-validation fix to ALL validate-gated creates.**
`assertObjectDoesNotExist(objectLabel, validate, connection?)` gained an optional `connection`; when
supplied it wraps the `validate()` call in `withExplicitStatelessHeader(connection)` (restored in a
`finally`). The root cause behind the #1 CreatePackage false-positive — a long stateful MCP session
leaves a lingering server session that makes the object-validation endpoint return a body the gate
misreads as "already exists" — applies to EVERY validate-gated create, not just packages. Wired
`connection` into all 7 non-package callers: table, view, domain, data_element, structure,
service_definition, function_module. (CreatePackage already wraps its whole handler, so its 2 calls are
left as-is.) **Verified LIVE:** CreateInterface (which now uses the same gate, see C) with a NEW name
created cleanly (no false-reject) and a DUPLICATE fast-failed `-32602 "already exists"` — exercises the
exact stateless-wrapped gate path all 7 handlers now share.

**B — CreateTransport success message shows the real number (was "unknown").**
The parsed create body often omits `tm:number`, so the message said "Transport request unknown created
successfully" even on success (the number was only in `uri`). `handleCreateTransport` now resolves the
number from the create URI's last segment (`…/object_name/DM2K900886`, validated against
`^[A-Z][A-Z0-9]{2}K\d{6}$`) and, failing that, a scan of the raw response, feeding both
`transport_request` and the message. **Verified LIVE:** CreateTransport → `message: "Transport request
DM2K900886 created successfully"`.

**C — existence pre-check added to interface + metadata_extension (DDLX).**
These two lacked the Plan-A fast-fail gate; both client wrappers expose a `validate()` returning
`{validationResponse}`, so they slot straight into `assertObjectDoesNotExist(…, connection)` (stateless-
pinned per A). **Deliberately NOT added:** behavior_definition / behavior_implementation (their create is
part of the delicate RAP mutual-dependency activation sequence — a gate there is high-risk, low-value),
and service_binding / unit_test (their client wrappers have NO `validate()` method). **Verified LIVE:**
CreateInterface duplicate fast-fails (above); metadata_extension uses the identical gate wiring
(build+typecheck verified; a live DDLX test needs a base CDS and would leave artifacts).

## Three follow-up fixes: CreatePackage stateless / CreateTransport locked-recovery / UBI main_source (2026-07-17, DM2)

Implemented the three follow-up candidates that had accumulated. Build clean (biome+tsc); unit suite
24 suites / 174 tests (added the #2 recovery test). Each verified live post-restart where possible.

**#1 CreatePackage — force explicit stateless around the whole handler.**
`handleCreatePackage` now wraps its network section (validation + create + read, BOTH the top-level
direct-POST path and the parented client path) in `withExplicitStatelessHeader(connection)` restored in
a `finally`. Root cause it addresses (root-caused the prior round): after heavy stateful RAP work the
shared MCP connection's lingering server session makes the `/packages/validation` POST return a body the
existence gate misreads as "already exists", so CreatePackage false-rejects EVERY new name until restart.
Sending the header explicitly terminates that session for these requests (same remedy as the P4
GetPackageContents nodestructure-bleed fix). **Verified:** no regression — created `$MCP_FIX_VERIFY`
(local, top-level) cleanly post-fix. The intermittent pollution false-positive is nondeterministic to
reproduce on demand, but the fix is the proven P4 pattern. (No DeletePackage tool → `$MCP_FIX_VERIFY`
is left in place, harmless, like `$MCP_TOP_TEST`.)

**#2 CreateTransport — recover from the post-create "locked" quirk.**
`handleCreateTransport` catch now detects `"Request <NUMBER> is locked; action canceled"`
(ADT_TM_COMMON_EXCEPTION / SCTS_ADT_MSG 009), extracts the number, and GETs
`/sap/bc/adt/cts/transportrequests/<NUMBER>` to confirm; if it exists, returns success (with a
`warning`) instead of throwing and leaving an orphan. **Verified:** the recovery BRANCH is covered by a
new unit test `src/__tests__/unit/createTransportLockedRecovery.test.ts` (mocks create→locked-throw +
GET→200 ⇒ success; GET→fail ⇒ original error re-thrown). Live this run the race did NOT reproduce (4
consecutive CreateTransport all succeeded normally), so the branch wasn't exercised against DM2 — hence
the unit test. Cosmetic `message: "…unknown…"` when the create response omits the number is unchanged
(number is in `uri`).

**#3 UpdateBehaviorImplementation — optional `main_source` param.**
When `main_source` is supplied, the handler no longer calls
`getBehaviorImplementation().update()` (which hardcodes the global class body to a bare skeleton and
drops any custom PUBLIC SECTION). Instead it writes the global class via `getClass().lock/update/unlock`
(inactive) then the CCIMP via `getLocalTypes().update({activateOnUpdate})` — the validated
UpdateClass+UpdateLocalTypes workaround, now a single tool call. Omitting `main_source` keeps the old
skeleton path (correct for most pools). **Verified LIVE (rigorous):** redeployed
`ZBP_DEMO_ABAP_RAP_RO_M_AS` via `main_source` with a BRAND-NEW public `CLASS-DATA num_test_x` that the
CCIMP references — activation succeeded (proves the custom main was actually written; a bare skeleton
would fail the class check on `num_test_x`), then restored the clean example source. NOTE: `GetClass` on
a behavior pool returns a canonicalized empty-class shell (no `FOR BEHAVIOR OF`, no class-data) — a
GetClass read quirk for ABPs, not evidence about what was written; rely on activation success.

## CreatePackage existence-gate false-positive from stateful-session pollution (2026-07-16, DM2, ROOT-CAUSED)

Deploying the `rap-codegen-skill` BDEF sample (a minimal unmanaged RAP stack — CDS `ZROOT_CDS` over
standard table t100 + bdef `ZROOT_CDS` + behavior pool `ZCL_BP_ROOT_CDS`) into a fresh package
`ZMCP_RAP_SAMPLE` + transport `DM2K900876` surfaced a **CreatePackage bug**: after a long session of
heavy stateful RAP work (four behavior stacks) + transport-lifecycle ops, `CreatePackage` rejected
**every** new name with `-32602 "Package X already exists"` — including brand-new names that GetPackage
AND SearchObject both confirmed do NOT exist. **Root cause (proven by probe):** a fresh-connection POST
to `/sap/bc/adt/packages/validation` for the same name returns `<SEVERITY>OK</SEVERITY>` with empty
SHORT_TEXT → `parseValidationResponse` correctly yields `valid:true, exists:undefined`. So the parser and
endpoint are fine — the LIVE MCP connection's session was polluted (same family as the P4 stateful
nodestructure bleed): after many stateful lock/activate cycles the shared connection returns a
`/packages/validation` body that the existence gate misreads as "exists". **An MCP restart cleared it** —
the identical `CreatePackage ZMCP_RAP_SAMPLE` then succeeded first try, and the full RAP sample deployed
+ activated via the proven order (CDS create→update+activate → bdef create→update inactive → ABP
skeleton → activate bdef alone → UpdateBehaviorImplementation CCIMP + activate). CDS activation only
warned about the deprecated `@AbapCatalog.preserveKey` annotation.
**Follow-up candidate:** the create handlers that flip session mode / lock should restore an explicit
`x-sap-adt-sessiontype: stateless` (like the P4 GetPackageContents fix) so a create's validation POST
can't inherit a lingering stateful session — otherwise a long-running MCP session's CreatePackage
(and possibly other validate-gated creates) can start false-positiving until restart. Also re-confirmed
the CreateTransport post-create "Request X is locked" quirk (request DM2K900876 WAS created despite the
error) — GetTransport the number before retrying.

## Service binding publish + transport lifecycle + additional-save RAP variant (2026-07-16, DM2, VALIDATED LIVE)

Third validation round into ZMCP_VALIDATION / transport DM2K900865, closing several long-open
"untested live" items:

**Service binding OData V4 — full publish/unpublish cycle (was "success path untested").** Built a
fresh service def `ZDEMO_ABAP_RAP_RO_SD` (`expose ZDEMO_ABAP_RAP_RO_M; expose ZDEMO_ABAP_RAP_CH_M;`)
over the now-active managed root → activate → CreateServiceBinding `ZDEMO_ABAP_RAP_RO_SB`
(ODATA_V4_WEB_API, activate=true; response shows `bindingCreated:true`, serviceUrlPrefix
`/sap/opu/odata4/sap/zdemo_abap_rap_ro_sb/srvd_a2x/`) → **PublishServiceBinding v4 → `severity:ok`
"published locally"** → **UnpublishServiceBinding v4 → `ok` "un-published locally"** → republish `ok`.
All green — the publish/unpublish success paths are now confirmed (the old note said no deployable
binding existed to test them). NOTE: the examples' own `ZDEMO_ABAP_RAP_CALC_SD` exposes the draft
entity and stays inactive (GetServiceDefinition → 400), so a fresh service def over ro_m was used.

**Transport lifecycle — all 4 CTS mutation tools (were "need a disposable transport").** On throwaway
workbench requests: `AddTransportUser` (added DDIC → new task under the request), `SetTransportOwner`
(→ DDIC then back → SHILI.MA, both confirmed via GetTransport), `DeleteTransport` (modifiable request,
deleted), `ReleaseTransport` (empty request → `released` "successfully released"). All green.
**QUIRK FOUND — CreateTransport reports failure on a request it actually created.** Two consecutive
CreateTransport calls threw `ADT_TM_COMMON_EXCEPTION` "Internal error: Request DM2K9008xx is locked;
action canceled" (SCTS_ADT_MSG 009), yet GetTransport showed the request DID get created (Modifiable,
correct owner/description) — the post-create finalize/read step races a transient CTS enqueue on the
freshly-allocated request number. Net effect: the create succeeds but surfaces an error, leaving an
orphan request. Retrying just creates another orphan. Handling: after a CreateTransport "locked" error,
GetTransport the number in the message before retrying — the request is probably already there.
Follow-up candidate: make handleCreateTransport tolerate this (treat "request X is locked" post-create
as success if X now exists).

**RAP additional-save variant `ro_m_as` + UpdateBehaviorImplementation main-source LIMITATION.** Deployed
the managed-with-additional-save stack (bdef `ZDEMO_ABAP_RAP_RO_M_AS` over table ZDEMO_ABAP_TABCA, with
`event created/updated/deleted`, internal action calc, determination det_modify; behavior pool
`ZBP_DEMO_ABAP_RAP_RO_M_AS` with an `lhc_` handler + an `lsc_` saver that `RAISE ENTITY EVENT`s and bumps
a **public** `CLASS-DATA num_raised_events`). **`UpdateBehaviorImplementation` cannot deploy this** — it
hardcodes the global class body to a bare skeleton (`CLASS … DEFINITION PUBLIC ABSTRACT FINAL FOR
BEHAVIOR OF …. ENDCLASS. CLASS … IMPLEMENTATION. ENDCLASS.` in adt-clients
core/behaviorImplementation/AdtBehaviorImplementation.js), overwriting any custom PUBLIC SECTION, so the
CCIMP's `zbp_…=>num_raised_events` reference won't compile. **Working alternative (no code change):**
after CreateBehaviorImplementation + activating the bdef alone, set the global class body with
`UpdateClass` (full main source incl. the public class-data, activate=false) and the CCIMP handlers with
`UpdateLocalTypes` (activate_on_update=true) — bypasses the skeleton overwrite. VALIDATED LIVE. So the
RAP behavior pool path has two flavours: `UpdateBehaviorImplementation` for pools whose global class is a
plain skeleton (e.g. ro_m), and `UpdateClass`+`UpdateLocalTypes` when the global class needs a custom
public section. Follow-up candidate: give UpdateBehaviorImplementation an optional main_source param.

**Unit-test regression pass (was "npm test not run on new files").** `npm run test:check` (tsc on test
tree) clean; `npx jest --testPathIgnorePatterns integration` → **23 suites / 172 tests, all pass**, 29s
(integration correctly skipped — no tests/test-config.yaml, so SAP-backed suites disable themselves).
Confirms the ActivateObjects/adtObjectOps/name-length changes broke nothing in the existing unit suite.
Integration (hard/soft) still needs a user-provided test-config.yaml + shared objects — a separate round.

**All 4 RAP flavours now deployed (managed / additional-save / unmanaged / draft).** Completing C, the
remaining two behavior stacks went in via the proven order (create bdef → update source inactive →
create ABP skeleton → activate bdef ALONE → update CCIMP + activate):
- **Unmanaged `ro_u`** — bdef `ZDEMO_ABAP_RAP_RO_U` (unmanaged, instance+global auth, feature-controlled
  actions) + class `ZBP_DEMO_ABAP_RAP_RO_U` with a **1031-line CCIMP** (self-managed transactional
  buffer `lcl_buffer`, full CRUD/lock/read/rba/cba handlers referencing lock object EZDEMO_ABAP_LOCK, +
  a saver persisting to rapt1/rapt2). Main class is a plain skeleton, so plain UpdateBehaviorImplementation
  worked. Proves the ~1000-line CCIMP round-trips faithfully through the inline source param.
- **Draft `draft_m`** — bdef `ZDEMO_ABAP_RAP_DRAFT_M` (`managed … with draft`, draft table
  zdemo_abap_draft, `late numbering`, draft actions Resume/Edit/Activate/Discard/Prepare, side effects,
  validation with %state_area/%element) + class `ZBP_DEMO_ABAP_RAP_DRAFT_M` (240-line CCIMP: handler +
  saver with `adjust_numbers` for late numbering). Plus the RAP BO **consumer** class
  `ZCL_DEMO_ABAP_RAP_DRAFT_LN_M` (445-line if_oo_adt_classrun demo driving the draft BO via EML).
- **Bonus closure:** the examples' own service def `ZDEMO_ABAP_RAP_CALC_SD` (exposes the draft entity)
  now **activates** — it had stayed inactive because the draft behavior didn't exist yet; deploying the
  draft stack resolved the dependency. (Old note "service def stays inactive" is now obsolete.)

**Package ZMCP_VALIDATION now ~50 objects.** Added across this round: SRVD ZDEMO_ABAP_RAP_RO_SD, SRVB
ZDEMO_ABAP_RAP_RO_SB (published), BDEFs ZDEMO_ABAP_RAP_RO_M_AS / RO_U / DRAFT_M + their ABP classes,
consumer ZCL_DEMO_ABAP_RAP_DRAFT_LN_M, and CALC_SD now active. Still NOT deployed: the ~37 big demo
classes (43k+ lines total — source-inline wall, abapGit territory) and table_function (AMDP/HANA).

## RAP behavior stack IS deployable via MCP + ActivateObjects BDEF fix (2026-07-16, DM2, VALIDATED LIVE)

Second examples-deploy round into ZMCP_VALIDATION / transport DM2K900865. Deployed **6 more objects,
all activated** (package now 41 objects), covering two object TYPES the package previously had none of
(**INTF** interface, **BDEF** behavior definition) and — most importantly — **disproving the earlier
note that the RAP behavior stack is a "wall" not doable by MCP**:
- Interfaces (INTF/OI): `ZDEMO_ABAP_GET_DATA_ITF`, `ZDEMO_ABAP_OBJECTS_INTERFACE` — Create→Update(source,
  activate) clean.
- **Full managed RAP behavior stack**: bdef `ZDEMO_ABAP_RAP_RO_M` (managed, action multiply_by_2 +
  validation val + determination det_add_text + global authorization) + behavior-impl class
  `ZBP_DEMO_ABAP_RAP_RO_M` (124-line CCIMP handler). The underlying tables RAPT1/RAPT2 + CDS RO_M/CH_M
  were already active in the package.
- Exception classes (CLAS/OC): `ZCX_DEMO_ABAP_ERROR_A` (cx_dynamic_check + if_t100_message, references
  msg class ZDEMO_ABAP_MESSAGES 001-005), `ZCX_DEMO_ABAP_ERROR_B` (cx_static_check + if_t100_dyn_msg).
  Created via CreateClass(superclass=CX_*_CHECK, final) → UpdateClass(full source, activate).

**KEY LESSON — RAP mutual-dependency activation order.** A bdef references its ABP class (`managed
implementation in class zbp_… unique`) AND the ABP class is `FOR BEHAVIOR OF <cds>`, so they're
mutually dependent. The working sequence is NOT "activate both together" — it is:
(1) CreateBehaviorDefinition(activate=false) → (2) UpdateBehaviorDefinition(real source, activate=false)
→ (3) CreateBehaviorImplementation (empty ABP skeleton) → (4) **activate the bdef ALONE**
(UpdateBehaviorDefinition activate=true — a managed bdef activates fine against an empty ABP skeleton)
→ (5) UpdateBehaviorImplementation(CCIMP handler code, activate=true). Step 5's syntax check resolves
`root~multiply_by_2` etc. only against the ACTIVE bdef; doing it before step 4 fails with
`"ROOT" is not a subentity of the root entity` (the class check ran against the still-empty active bdef).

**BUG FOUND & FIXED — ActivateObjects threw on synchronous (single-BDEF) activations.**
`ActivateObjects` on `[{name:'…', type:'BDEF'}]` failed with
`Failed to extract activation run ID from response headers`. Root cause: adt-clients'
`activateObjectsGroup` (core/shared/groupActivation.js) uses the ASYNC `/sap/bc/adt/activation/runs`
endpoint, which REQUIRES a `Location: …/activation/runs/{runId}` header, then polls + reads results.
But SAP activates fast/small object sets SYNCHRONOUSLY, returning the result inline with NO Location
header → `extractRunId` returns null → throw. **Fix (in THIS repo, not the node_modules dep):**
new `activateAdtObjects()` in `src/lib/adtObjectOps.ts` POSTs to the SYNCHRONOUS `/sap/bc/adt/activation`
endpoint (`method=activate&preauditRequested=…`, result inline, no run-ID step) — the same endpoint
every Update* handler already uses. `handleActivateObject` now calls it instead of
`client.getUtils().activateObjectsGroup`. Includes a local `buildActivationUri(name,type)` (mirrors the
package's non-exported buildObjectUri; accepts short+full type codes; BDEF→`/sap/bc/adt/bo/behaviordefinitions/`
which is the CORRECT bdef path, unlike the package map's `ddic/bdef/sources`). `activateAdt` (single
object) now delegates to `activateAdtObjects`. Build clean (biome+tsc). **VALIDATED LIVE (2026-07-16,
post-restart, DM2):** the original repro `ActivateObjects [{BDEF}]` no longer throws (returns a parsed
result); a definitive inactive→active test — CreateInterface `ZIF_MCP_ACTTEST` ($TMP) →
UpdateInterface(source, activate=false, left inactive) → **ActivateObjects [{INTF}]** →
`success:true, activated:true, checked:true` → DeleteInterface cleanup — all green. NOTE: activating an
ALREADY-active object returns `activated:false / 0 messages` (SAP has nothing to activate → no-op), so a
`success:false` there is expected, not a regression.

## MSAG / ENQU / XSLT CRUD tools (2026-07-16, DM2, VALIDATED LIVE)

Added full CRUD for three object types the MCP previously could NOT create (the examples-deploy
round flagged them as "no MCP create tool"). `@mcp-abap-adt/adt-clients` has no wrapper for them, and
abap-adt-api's static `CreatableTypes` list only had MSAG — but the LIVE `/sap/bc/adt/discovery` on
S/4 7.56 exposes create collections for all three (authoritative over the static list): `messageclass`,
`ddic/lockobjects/sources`, `xslt/transformations`. So all three are ADT-REST-doable; implemented via
direct `makeAdtRequest` (same bypass pattern as handleCreateView / P6 CreatePackage).

**14 new tools** (high = C/U/D + Activate; readonly = Get):
- XSLT (transformation): `CreateXslt` `UpdateXslt` `DeleteXslt` `ActivateXslt` `GetXslt` — source-based
  (`/sap/bc/adt/xslt/transformations/{n}` + `/source/main`, type XSLT/VT)
- MSAG (message class): `CreateMessageClass` `UpdateMessageClass` (REPLACE-semantics message list)
  `DeleteMessageClass` `GetMessageClass` — structured `<mc:messages mc:msgno mc:msgtext
  mc:selfexplainatory>`; active-on-save (no activate step); names ≤20
- ENQU (lock object): `CreateLockObject` `UpdateLockObject` `DeleteLockObject` `ActivateLockObject`
  `GetLockObject` — structured `<enqu:content>` (primaryTable + lockMode E/S/X/O + allowRFC); SAP
  auto-generates lockParameters + ENQUEUE_/DEQUEUE_ FMs on activation

**Shared infra:** `src/lib/adtObjectOps.ts` (getAdt / lockAdt / unlockAdt / **runLocked** /
putAdtContent / putAdtSource / deleteAdt / activateAdt / setSessionMode) + `src/lib/lockObjectXml.ts`
(buildLockContent). `ABAP_NAME_MAX_LENGTH` gained message_class:20 / xslt:30 / lock_object:16.
Registered: C/U/D+Activate in HighLevelHandlersGroup, Get in ReadOnlyHandlersGroup.

**CRITICAL lesson — stateful session continuity (cost 2 restarts to find):** lock + mutate + unlock
MUST share ONE server session. A per-request `x-sap-adt-sessiontype: stateful` HEADER is NOT enough —
each call lands in a different session, so the lock registers in session A and the PUT/DELETE from
session B is rejected `403 ExceptionResourceNoAccess "User … is currently editing …"`, AND the lock
leaks (orphaned enqueue). Fix: `connection.setSessionType('stateful')` (cookie replay) around the whole
lock→mutate→unlock block, restore `'stateless'` after — exactly what adt-clients' AdtView does. This
is `runLocked`. Also: `Create*` handlers force `setSessionType('stateless')` before the POST, else a
shared connection left stateful by a prior op makes the create hold an implicit edit lock that blocks
the next Update. VALIDATED LIVE (DM2 $TMP, post-restart): XSLT create→update+activate→get→delete;
MSAG create→update(3 msgs incl. `&1/&2`)→get→delete; ENQU create(over USR02)→activate (auto-generated
MANDT/BNAME lock params + ENQUEUE_/DEQUEUE_EZMCP_LOCK)→get→delete. All green.

**HARDENING — per-connection mutex `runExclusive` (2026-07-16).** `setSessionType` is connection-GLOBAL
and the MCP server dispatches tool calls CONCURRENTLY on one shared connection. Two session-mode-touching
ops racing (a `Create*` flipping stateless while a `runLocked` block is mid lock→mutate→unlock) makes the
mutate land in the wrong session → 403 + a LEAKED enqueue that survives restarts (this locked
ZDEMO_ABAP_MESSAGES during the examples redeploy — UpdateMessageClass + CreateXslt were fired in
parallel). Fixes: (a) each `Create*` sets `setSessionType('stateless')` SYNCHRONOUSLY on the line immediately
before its POST (no `await` in between) so the request captures stateless mode and a concurrent op
can't flip it first — a stateful create POST leaves the new object holding an implicit edit lock that
then blocks the follow-up Update; wrapping the create in an extra `await` (an earlier `runExclusive`
attempt) reintroduced the race nondeterministically, so keep it synchronous. (b) `runLocked` (update/
delete) is serialized through a process-global `runExclusive` chain. (c) `lockAdt` translates the raw
403 `ExceptionResourceNoAccess` HTML into a clean "locked by an existing edit session — clear in SM12
or wait" message. **Rule: never issue two mutating ADT tool calls in PARALLEL** — the MCP server can run
tool calls in isolated contexts, so an in-process mutex cannot fully serialize them; a create racing an
update can still self-lock. Sequential mutation is reliable. CreateXslt also gained a
`transformation_type` param (XSLTProgram default | SimpleTransformation) so ST objects create correctly.

## examples full-deploy validation (2026-07-16, DM2, package ZMCP_VALIDATION / transport DM2K900865)

Deployed the abap-cheat-sheets abapGit repo (`E:/Workspace/ABAP/SAP-EXAMPLES/abap-cheat-sheets/src`,
~79 objects) object-by-object via the MCP into the persistent Z package to exercise every create path
with real, complex example content. **26 objects created, 25 activated** (confirmed via
GetPackageContents):
- **Tables 9/9** — abapGit stores tables as classic DDIC XML (DD02V/DD03P); MCP `UpdateTable` wants
  DDL, so each field list was hand-converted to `define table` DDL. Covered currency
  (`@Semantics.amount.currencyCode`) / quantity (`@Semantics.quantity.unitOfMeasure`) reference
  fields, `sysuuid_x16`/`timestampl` data-element types, and the draft table's
  `include sych_bdl_draft_admin_inc;`. All CreateTable→UpdateTable(DDL)→activate.
- **CDS 15/16** — CreateView→UpdateView(source)→activate. 9 non-RAP (incl. the 238-line
  operands/expressions view with typed literals, `replace_regexpr` — note the raw file literally
  contains `\\d`, double backslash — unit_conversion, session vars). 6 RAP CDS deployed
  source-only (activate=false) then **activated together via ActivateObjects** — required because the
  managed root↔child compositions are mutually referential (rap_ro_m↔rap_ch_m, rap_ro_u↔rap_ch_u)
  and can't activate individually. table_function NOT done (depends on AMDP class → HANA).
- **Class 1** (sample) — `zcl_demo_abap_aux` (750 lines, data generator) via
  CreateClass→UpdateClass(full source string)→activate. Proved the class path handles a real
  substantial class incl. string-template `\n` escaping + bulk `VALUE #( )` — activation success = the
  full source (with escapes) round-trips losslessly through the single `source_code` string param.
- **Service definition 1** — created with source but activation FAILS: it exposes the draft entity
  ZDEMO_ABAP_RAP_DRAFT_M, whose activation needs the `with draft` behavior definition first (RAP is an
  atomic activation cluster: CDS + bdef + behavior-pool class activate as a unit).

**Key limits found (important for future "deploy a whole repo" asks):**
1. **No MCP create tool** for message class (msag), lock object (enqu), or XSLT — 5 repo objects
   undeployable by type.
2. **Source-size wall:** the 38 remaining demo classes total **43,802 lines**. `UpdateClass` /
   `UpdateView` / `UpdateBehaviorDefinition` only take source as an INLINE string param (no file-path
   input), so faithfully inlining tens of thousands of lines can't fit one context window and risks
   transcription errors on escaping. A moderate single class (≤~1k lines) is fine; a whole repo is not.
3. **RAP behavior stack** (4 bdef + 4 zbp behavior-impl classes) — bdefs won't activate without their
   impl classes and vice-versa. **UPDATE 2026-07-16: this is NOT a wall — the full managed stack (bdef
   + behavior-impl class) DOES deploy via MCP; see the top "RAP behavior stack IS deployable" section
   for the correct activation ORDER (activate bdef alone first, then the class). NOT "ActivateObjects
   together".** The only real constraint left is the source-inline size of the largest handler classes.
**Takeaway:** the MCP is for targeted single-object ops (every object TYPE is proven to work); a
faithful full-repo deploy with dependency ordering is fundamentally an abapGit pull, not an MCP job.
GetPackageContents descriptions were all correct (P4 fix stable after stateful creates). Objects left
in place (persistent validation package; no DeletePackage tool exposed).

## Object name-length guard (2026-07-16, DM2, VALIDATED LIVE)

SAP DDIC/OO create endpoints do NOT syntax-check object-name length — an over-long name is
**silently TRUNCATED**, so the create then hits the truncated name and fails with a misleading
"already exists" error (reported by user for tables > 16 chars). Fix: a shared pre-flight guard
`assertNameLength(objectType, name, label)` + `ABAP_NAME_MAX_LENGTH` map in `src/lib/utils.ts`
throws a clean `McpError(InvalidParams)` BEFORE any SAP round-trip when the name exceeds the type
limit. Limits: table/view 16, cds_view/domain/data_element/structure/class/interface/
function_module/package 30, function_group 26, program 40. Unlisted types are a no-op (no false
rejects). Wired into every high create handler (table high+low, domain, data_element, structure,
class, interface, function_group, function_module, view→`cds_view`, program, package) right after
`.toUpperCase()`; the too-long table_name schema descriptions also note the 16-char cap.
**VALIDATED LIVE (2026-07-16, post-restart, DM2 $TMP):** CreateTable 17ch → `-32602` reject (no
truncation); CreateDomain 31ch → reject; CreateFunctionGroup 27ch → reject; CreateTable 16ch
(boundary) → created OK (no false reject) → DeleteTable cleaned up. Offline boundary sweep against
compiled dist also confirmed each limit (=limit OK, +1 THROW).

## Full-function validation round (2026-07-16, DM2 $TMP, examples = abap-cheat-sheets)

Systematic sweep exercising the MCP against live DM2 with real example objects. Working log:
scratchpad `validation-log.md`. Findings + fixes (all committed on main, **P1 + P2 VERIFIED LIVE
post-restart**):

- **P1 (fixed, `36b96c6`) — logon-language mismatch broke every description-bearing create.** SAP
  uses the session logon language as a new object's original language and IGNORES the payload
  `adtcore:masterLanguage`; the connection layer never sent `sap-language`, so logon = account
  default (ZH) while payloads declared EN (SAP_LANGUAGE=en) → CreateView 400, CreateDataElement
  "缺少描述", etc. Fix: `createAdtClient` now wraps `connection.makeAdtRequest` to inject
  `sap-language == SAP_LANGUAGE` (default EN) on every request (idempotent, never overrides an
  explicit value). Supersedes the per-handler CreateView hack (kept, harmless).
- **P2 (fixed, `5bccb34`) — GetWhereUsed 404 for ALL object types on S/4 7.56.** adt-clients
  `getWhereUsedList` does a `/usageReferences/scope` PRE-FLIGHT POST this system doesn't expose.
  Rewrote `handleGetWhereUsed` to do the single direct POST (empty `<affectedObjects/>`, default
  scope) like Eclipse / abap-adt-api, with a local type→URI map (DDIC lowercase, OO/prog uppercase,
  FM as `GROUP|FM`).
- **P4 (logged, deferred) — GetPackageContents returns MISMATCHED descriptions** (names/types
  correct, `description` scrambled/lagged across objects). `parseNodesToItems` reads `node.DESCRIPTION`
  per node and `fetchNodeStructure`/`readNodeValue` look correct, so the misassociation is in the raw
  `/repository/nodestructure` XML (DESCRIPTION↔SEU_ADT_REPOSITORY_OBJ_NODE) or node caching. Follow-up:
  capture the raw $TMP nodestructure XML, inspect DESCRIPTION association, then re-map in the handler.
  Not a blocker (names/types correct; a blind fix risks making it worse).
- **P3 (addressed) —** `total_rows: 0` is NOT a bug: SAP's `<dataPreview:totalRows>` is often 0
  unless a count was requested (confirmed via abap-adt-api fixtures). GetSqlQuery/GetTableContents
  now also return `returned_rows` (actual row count) to remove the misleading 0. GetTypeInfo domain
  sparseness deferred (GetDomain already returns full datatype/length/fixed values).
- **P6 (FIXED, direct-POST bypass) — CreatePackage now makes a TRUE top-level package.** `@mcp-abap-adt/adt-clients`
  `AdtPackage.validate()`/`create()` hard-throw "Super package is required" BEFORE any network call, so a
  top-level package can't go through the client — but the underlying low-level `createPackage` /
  `validatePackageBasic` do NOT require a parent (they emit an empty `<pak:superPackage/>`), and those
  modules aren't exported (`exports` exposes only `.`). Fix (`handleCreatePackage.ts`): when
  `super_package` is absent and type≠`structure`, take a direct-POST path (`createTopLevelPackageDirect`)
  that replicates the two low-level requests via `connection.makeAdtRequest` — a `/packages/validation`
  existence pre-check (reusing `assertObjectDoesNotExist`, no `packagename` param) then a POST
  `/sap/bc/adt/packages` with the empty-`<pak:superPackage/>` XML (corrNr when transportable), followed
  by a long-poll read to confirm. Because `createAdtClient(connection)` has already wrapped
  `makeAdtRequest` with the P1 sap-language injector, these direct calls inherit the same logon-language
  pinning. `software_component` is required on this path (mirrors low-level create.js). The parented path
  (super_package present) is unchanged — still uses the client. **VALIDATED LIVE (2026-07-16,
  post-restart, DM2):** CreatePackage `$MCP_TOP_TEST` (no super_package, software LOCAL) → success;
  GetPackage confirmed an EMPTY `<pak:superPackage/>` (a true top-level package), responsible=SHILI.MA,
  masterLanguage=EN. Two interim errors proved the bypass reaches SAP (not the client's pre-network
  throw): `Z*` may not use software component LOCAL (only `$*`/`TEST*`), and `PAK/049` "valid user as
  person responsible" — the latter fixed by injecting `adtcore:responsible`/`adtcore:masterSystem` from
  getSystemContext() (commit `b8b3041`). NOTE: no DeletePackage tool is exposed, so the disposable
  `$MCP_TOP_TEST` local package was left in place (harmless, non-transportable).

## Transportable deploy validation (2026-07-16, DM2, package ZMCP_VALIDATION, transport DM2K900865)

Live end-to-end validation of the NON-$TMP / transportable path (kept, not deleted, per request):
- `CreateTransport` (workbench) → **DM2K900865** (target LOCAL). NOTE cosmetic: response `message`
  says "unknown" instead of the created number (number is in the `uri`).
- `CreatePackage` **ZMCP_VALIDATION** (super_package ZRAP100, software HOME, record_changes, transport
  DM2K900865) → created OK.
- Deployed 5 objects into it WITH the transport (all activated): Domain ZMCP_DOM, DataElement ZMCP_DE
  (on ZMCP_DOM), Table ZMCP_T (field typed by ZMCP_DE), CDS view ZMCP_CARR_V (on scarr), Class
  ZCL_MCP_DEMO. Every create/update/activate honored `transport_request` — transportable path works.

**P4 ROOT-CAUSED & FIXED (2026-07-16):** GetPackageContents returned scrambled descriptions (DTEL/TABL
showing the DOMA sibling's text, worsening to all-DOMA across repeated calls). Isolated with a
standalone probe: the raw `/repository/nodestructure` per-type XML is CORRECT, and adt-clients
`getPackageContentsList` on a plain connection is CORRECT across calls — but flipping the connection to
`setSessionType('stateful')` REPRODUCED it exactly (call 1: DTEL/TABL wrong; call 2: all wrong), and
`setSessionType('stateless')` restored all-correct. **Root cause:** the nodestructure endpoint bleeds a
node's DESCRIPTION from a previously-fetched node when a STATEFUL server-side session is alive;
create/lock handlers leave one open on the shared cached connection, so a later GetPackageContents
inherits it. **First fix attempt (`setSessionType('stateless')`) was INSUFFICIENT** — verified live it
did NOT clear a session already established by a prior create: it only OMITS the `x-sap-adt-sessiontype`
header, it doesn't terminate the lingering session. **Working fix:** send an EXPLICIT
`x-sap-adt-sessiontype: stateless` header on the node-fetch requests (shared helper
`withExplicitStatelessHeader(connection)` in utils.ts, used by `handleGetPackageContents` +
`handleGetPackageTree`, restored in a `finally`). Proven in a standalone probe: establish stateful →
scrambled; explicit-stateless header → all-correct across repeated calls. **VALIDATED LIVE
(2026-07-16, post-restart, DM2):** after a stateful CreateDomain, GetPackageContents ZMCP_VALIDATION
returned all 5 descriptions correct (ZMCP_DE="...DE", ZMCP_T="...TABLE" — previously both DOMA). Fixed.

Passed live (language-independent): GetClass, SearchObject, GetTableContents/GetSqlQuery (data),
GetObjectStructure, RunAtc (0 findings), full Table lifecycle (Create→UpdateTable DDL+activate→Get),
Domain Create→Get (type ZH correct), Plan A existence gate (dup fast-fail + new name OK).

**Post-restart verification (2026-07-16, DM2 $TMP):** P1 fix confirmed across 12 object types —
CreateDataElement (no more "缺少描述"), CreateInterface+Update+activate, CreateProgram+Update+activate,
CreateClass+Update+activate, CreateFunctionGroup, CreateFunctionModule, CreateServiceDefinition,
CreateMetadataExtension (all created cleanly; earlier: table/structure/view/domain). P2 fix confirmed:
GetWhereUsed on unused domain → 0 refs (no 404), S_CARR_ID → 38 refs, class → large result (OO path
OK). All test objects deleted afterward. NOT exercised (complex RAP interdependencies): behavior
definition/implementation, service binding publish, unit-test run.

## Local Changes Status (handoff 2026-07-01, committed 2026-07-14)

This clone (origin: rdc.hand-china.com/gitlab/SAP_ABAP/mcp-abap-adt, based on upstream
fr0ster/mcp-abap-adt v7.0.3) carries **local extensions** (committed on main, not in any npm
release), consumed as a stdio MCP server by the RAP lab at `E:/Workspace/RAP/rap-gen-loop`
(its `.mcp.json` → `bin/mcp-abap-adt.js` `--env-path=<per-system .env>` `--exposition=readonly,high`).

**Extension files:**
- NEW `src/lib/atcParser.ts` — shared ATC XML→JSON parsing
- NEW `src/handlers/system/readonly/handleRunAtc.ts` — `RunAtc`: one-shot ATC (variant→worklist→run→findings), multi-object object sets
- NEW `src/handlers/system/readonly/handleGetAtcCustomizing.ts` — `GetAtcCustomizing`
- NEW `src/handlers/system/readonly/handleGetAtcWorklist.ts` — `GetAtcWorklist` (re-read by worklist_id)
- NEW `src/handlers/service_binding/high/handlePublishServiceBinding.ts` — `PublishServiceBinding` (OData V2/V4 publish jobs); exports the shared `publishUnpublish` core
- NEW `src/handlers/service_binding/high/handleUnpublishServiceBinding.ts` — `UnpublishServiceBinding` (own file per the repo's one-`TOOL_DEFINITION`-per-file convention; reuses `publishUnpublish`)
- MOD `src/lib/handlers/groups/SystemHandlersGroup.ts` / `HighLevelHandlersGroup.ts` — registrations
- MOD `README.md`, NEW `README.zh-CN.md` — document install-from-source + the extensions
- NEW `src/lib/domainXml.ts` — robust domain XML read-modify-write (`patchDomainContent` /
  `writeDomainContent`) via fast-xml-parser; **inserts** the `<doma:content>` subtree when missing
- MOD `src/handlers/domain/high/handleCreateDomain.ts` / `handleUpdateDomain.ts` — write type info
  via `writeDomainContent` instead of `client.getDomain().update()` (see domain fix note below)
- MOD `src/handlers/domain/low/handleUpdateDomain.ts` — `UpdateDomainLow` now forwards ALL properties
  (was dropping datatype/length/decimals/etc.) via `writeDomainContent`; `CreateDomainLow` unchanged
  (correct bare-create by design)
- NEW `src/handlers/system/readonly/handleGetFixProposals.ts` / `handleGetFixEdits.ts` — `GetFixProposals`
  / `GetFixEdits`: ABAP quick-fix proposals + computed edit deltas (ports of abap-adt-api
  fixProposals/fixEdits; read-only — they compute, they do not write source)
- NEW (2026-07-15, absorbed from mcp-abap-abap-adt-api / abap-adt-api) — 9 tools:
  - `src/handlers/system/readonly/handlePrettyPrintSource.ts` — `PrettyPrintSource` (POST
    `/abapsource/prettyprinter`, text/plain in+out)
  - `src/handlers/system/readonly/handleGetPrettyPrinterSettings.ts` — `GetPrettyPrinterSettings`
  - `src/handlers/system/high/handleSetPrettyPrinterSettings.ts` — `SetPrettyPrinterSettings`
    (mutates a system-wide setting; high group)
  - `src/handlers/system/readonly/handleGetObjectRevisions.ts` — `GetObjectRevisions` (GET object →
    follow `versions` atom:link → parse feed; class includes supported via `include_name`)
  - `src/handlers/system/readonly/handleGetAbapDocumentation.ts` — `GetAbapDocumentation` (POST
    `/docu/abap/langu`, returns HTML)
  - `src/handlers/transport/high/handleReleaseTransport.ts` / `handleDeleteTransport.ts` /
    `handleSetTransportOwner.ts` / `handleAddTransportUser.ts` — transport lifecycle mutations
    (ListTransports already covered userTransports; these complete the create-only support)

**Validation:** all verified against live ED1800 (S/4HANA, SAP_BASIS 7.56): ATC multi-object run
parsed 115 real findings incl. quickfix_info/link; publish routes (v2/v4 publish, v4 unpublish)
return parseable StatusMessages (success path untested — no deployable binding exists yet).
Full `npm run build` (biome + tsc) clean; `npm test` NOT yet run on new files.

**Design decision to preserve:** ATC exemption-request tools (atcRequestExemption etc.) are
deliberately NOT implemented — suppressing findings must stay a human decision.

**Domain create/update fix (2026-07-15):** `@mcp-abap-adt/adt-clients` writes domain type info with
a regex patch (`patchDomainXml` in `core/domain/update.js`) that can only *replace* elements already
present. A freshly created domain is POSTed bare (root + packageRef, no `<doma:content>`), so
datatype/length/decimals/description were silently dropped on create — the domain activated with
default type. `decimals` was also skipped for value 0 (`patchIf` treats 0 as falsy). Fix bypasses
that builder step: `writeDomainContent` GETs the current XML, parses it, inserts the missing
`<doma:content>/<doma:typeInformation>` subtree, and PUTs it back. Basic create writes only the
mandatory typeInformation; optional output/value blocks are written only when the caller supplies
those fields. NOTE: `patchDomainContent` logic verified offline (parse→insert→build, single prolog);
the actual PUT still needs one live confirmation on ED1800. Low-level `CreateDomainLow`/`UpdateDomainLow`
share the same root cause and are NOT yet fixed.

**Structure create fix (2026-07-15):** `handleCreateStructure.ts` accepted a required `fields`
array but never applied it — it created the object with `ddlCode:''` (leaving the placeholder
`component_to_be_changed : abap.string(0)`) and had a TODO where DDL generation belonged, so every
CreateStructure produced an empty structure. Fix: `buildStructureDdl` generates the DDL from the
fields/includes (mandatory `@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE` annotation +
`abap.<type>(len[,dec])` per field) and writes it via the proven `client.getStructure().update(...,
{lockHandle})` path before unlock/activate. Verified live on DM2: the exact create-bare →
UpdateStructure(full DDL) → GetStructure(4 fields present) sequence the fix automates works.
**VALIDATED LIVE (2026-07-15, post-restart):** CreateStructure ZDEMO_ABAP_S_CARR ($TMP, 4 CHAR
fields) → GetStructure returned all 4 real fields + the `#NOT_EXTENSIBLE` annotation (no
`component_to_be_changed` placeholder) → DeleteStructure cleaned up. Fix confirmed working.

**CDS/DDL create — root cause FOUND & FIXED (2026-07-15):** the `CreateView` HTTP 400 was NOT
`$TMP`/endpoint-version. Surfacing the ADT body (see error-passthrough fix) revealed
`DDIC_ADT_DDLS/016`: *"Language EN for creation of description is not equal to original ZH"*. The
DDL endpoint sets a new object's **original language = the session's logon language**, then requires
the payload's `adtcore:masterLanguage` to equal it. The `@mcp-abap-adt/connection` layer never sends
`sap-language`, so the logon language is the SAP **account default** (this account: ZH), while
`core/view/create.js` declared `masterLanguage` from `SAP_LANGUAGE` env (`en`) → EN≠ZH → 400. This is
also why CreateClass worked (class endpoints don't enforce language equality) but CreateView didn't.
**Fix (`handleCreateView.ts`):** stop delegating the metadata POST to `client.getView().create()`
(which can't inject query params); POST `/sap/bc/adt/ddic/ddl/sources` directly with a `sap-language`
query param whose value == the declared `masterLanguage` (from `getSystemContext().masterLanguage` /
`SAP_LANGUAGE`, upper-cased, default `EN`). Logon-language and declared-language are now equal by
construction on any account. `validate()` still runs via the client (it doesn't create the object).
**VALIDATED LIVE (2026-07-15, post-restart, DM2):** full CDS pipeline end-to-end — CreateView
ZDEMO_ABAP_CARR_VE ($TMP, no 400) → UpdateView (real `define view entity` on scarr, activate=true;
lock→check→update→unlock→check→activate all pass, only search-help warnings) → GetView (active
source matched) → DeleteView (cleaned up). Language-mismatch fix confirmed working.

**Existence pre-check for Create* (Plan A, 2026-07-15):** create handlers historically discovered a
name clash only *after* attempting create (or later in long lock→update→activate chains, risking
half-created objects) — because the adt-clients `validate()` wrappers RETURN the ADT
object-validation response but never interpret it (`errors` array always empty). The ADT validation
endpoint already reports name-taken (via `<exc:exception>` `ResourceAlreadyExists` / "already
exists", or `CHECK_RESULT`). Fix reuses the existing `parseValidationResponse` (src/lib/utils.ts) via
a new shared gate `assertObjectDoesNotExist(objectLabel, validateThunk)` (also in utils.ts): runs
validate(), interprets the result (handles both the RETURN path and the class-style THROW-on-4xx
path), and throws a clean `McpError(InvalidParams, "<X> already exists…")` BEFORE create when the
name is taken. Gates ONLY on `exists` (name-taken) — other validation outcomes still let create()
proceed / surface as before, so no new false rejections. **Wired into 8 handlers:** table, structure,
view, domain, data_element, function_module, package, service_definition. **Already equivalent
(untouched):** program (parses validationResponse, throws on `valid===false`), function_group (parses
on the throw path, has bespoke Kerberos handling), class (bespoke: on validate 400 reads the object
to confirm existence). **NOT yet covered (no validate() call in the handler — follow-up):** interface,
behavior_definition, behavior_implementation, metadata_extension (ddlx), service_binding, unit_test.
**LIVE TEST #1 (2026-07-15, DM2) exposed a localization bug → fixed:** duplicate CreateTable did NOT
fast-fail — it reached create() and returned a Chinese message (`具有名称 … 已经存在`, exception
`type=InvalidObjName`, T100 `SWB_TOOL/016`). Two root causes in `parseValidationResponse`: (a) the SAP
message text is localized to the logon language (ZH here), so matching English `"already exists"`
missed it; (b) with fast-xml-parser, `<type id="…"/>` / `<message lang="…">…` parse to OBJECTS
(`{'@_id'}` / `{'@_lang','#text'}`), but the code treated them as strings → `.includes`/`.toLowerCase`
threw → whole parse fell to the catch → `exists` never set. Fix: coerce type/message via `#text`/`@_id`,
and detect existence LANGUAGE-INDEPENDENTLY via the exception `type` id (`*AlreadyExists*`,
`InvalidObjName`, `InvalidClifName`) instead of localized text. **VALIDATED LIVE (2026-07-15,
post-restart, DM2):** duplicate CreateTable ZDEMO_ABAP_T_X → fast `McpError(-32602)` "already
exists" at validate (before create/lock); new name ZDEMO_ABAP_T_Y still created fine (no false
reject); both cleaned up. Existence pre-check + language-independent detection confirmed working.

**Reference implementations:** `E:/Workspace/mcp/abap-adt-api` (build/api/cds.js = V2 publish,
build/api/rapgenerator.js = V4 publish, atc flow) and `E:/Workspace/mcp/mcp-abap-abap-adt-api`.

**Live validation on DM2 (2026-07-15):** a full deploy test ran against the live DM2 system
(server registered in the RAP lab as `adt-dev`, `--exposition=readonly,high`) using
`zcx_demo_abap_error_b` from `E:/Workspace/ABAP/SAP-EXAMPLES/abap-cheat-sheets` (a 33-line,
zero-Z-dependency exception class) in `$TMP`. Pipeline verified end-to-end:
CreateClass → UpdateClass → CheckClass (0 errors) → ActivateClass → GetClass (active source
matched) → DeleteClass (cleaned up; SearchObject confirms gone). Absorbed tools confirmed live:
`PrettyPrintSource`, `GetPrettyPrinterSettings` (indentation=true, style=keywordUpper),
`GetObjectRevisions` (1 revision; version id/title blank for a `$TMP` object with no transport
version — expected, matches abap-adt-api behavior), `GetAbapDocumentation` (returns real
"ABAP Keyword Documentation" HTML). STILL untested live: `SetPrettyPrinterSettings` (mutates a
system-wide setting) and the 4 transport-lifecycle mutations (need a real transport request;
`$TMP` has none and release/delete are irreversible).

**Open items:** (1) run tests on the new files (`npm test` still not run). — `npm run docs:tools`
DONE 2026-07-15 (AVAILABLE_TOOLS_*.md regenerated; 322 tools). (2) Remaining live confirmation:
`SetPrettyPrinterSettings` + the 4 CTS lifecycle tools (release/delete/owner/addUser) — need a
disposable transport request on a live system.
**Repo status:** this fork is now maintained **independently of upstream fr0ster** — no upstream
PR is planned; local design conventions win.
**Constraint:** the RAP-lab session must restart its MCP client after any rebuild here; keep the
`bin/mcp-abap-adt.js` + `--env-path` + `--exposition` CLI contract stable.

## Testing

### Integration Tests

Integration tests run against a real SAP system. Two modes:

- **Soft mode** (default, `integration_hard_mode.enabled: false`): calls handlers directly, no MCP subprocess.
- **Hard mode** (`integration_hard_mode.enabled: true`): spawns full MCP server via stdio, calls tools through MCP protocol.

**Strategy**: Run soft mode for mass regression testing. Use hard mode only for targeted verification of recent changes.

**Shared objects**: Before the first test run, create shared SAP objects (tables, CDS views, service definitions, classes) that some tests depend on:
```bash
npm run shared:setup     # first run only, persists across test runs
npm run shared:check     # verify they exist
```

**Important**: Shared object setup and SAP environment verification require collaboration with the user. Don't try to automate everything — run `shared:setup` once, show the result, and ask the user to verify activation in ADT. If activation fails, ask the user what they see rather than retrying blindly.

**Running integration tests**: Always save full output to a log file — do NOT truncate with `tail`. Tests take 15-25 minutes; use `timeout 1800` (30 min) or `run_in_background` with no timeout truncation. This avoids re-running long tests just to see errors.

```bash
# Soft mode (mass run) — save full log
npm run test:integration 2>&1 | tee /tmp/integration-test.log

# Hard mode (targeted, in test-config.yaml set integration_hard_mode.enabled: true)
npm test -- --testPathPatterns=<specific-test>
```

### Test Configuration

All test parameters live in `tests/test-config.yaml` (gitignored). The template (`tests/test-config.yaml.template`) works out of the box with sensible defaults.

**Setup:**
```bash
cp tests/test-config.yaml.template tests/test-config.yaml
# Edit ONLY the lines marked "# ← CHANGE"
```

**Required changes** (marked `# ← CHANGE`):
- `environment.env` — session .env file name (`"e19.env"`, `"mdd.env"`) from standard sessions folder
- `environment.system_type` — `"onprem"`, `"cloud"`, or `"legacy"`
- `environment.connection_type` — `"http"` (default) or `"rfc"`
- `environment.default_package` — dev package (`ZMCP_TEST`, `$TMP`)
- `environment.default_transport` — transport request or `""` for local packages
- `shared_dependencies.package` — package for shared test objects
- `shared_dependencies.software_component` — `"LOCAL"`, `"HOME"`, etc.

Everything else (object names, timeouts, CDS sources, unit test code) has working defaults. See `docs/development/tests/TESTING_GUIDE.md` for full details.

### available_in

`available_in` in `TOOL_DEFINITION` restricts tool to specific SAP environments. If omitted, the tool is available everywhere. Only set it when a tool genuinely doesn't work on some platform (e.g., Programs are onprem-only):

```typescript
available_in: ['onprem', 'legacy'] as const,  // not available on cloud
```

Values: `'onprem'` | `'cloud'` | `'legacy'`. If omitted, tool is available everywhere. Test-level `available_in` is controlled separately in `test-config.yaml.template`.

### Cloud vs On-Prem

- Programs are NOT available on ABAP Cloud (`available_in: ['onprem', 'legacy']`)
- Runtime profiling (class-based) and dumps work on both cloud and onprem
- `RuntimeRunProgramWithProfiling` is onprem-only (no programs on cloud)

## npm Package Verification

When checking whether an installed npm package contains specific code, always search inside `node_modules/` directly (e.g., `grep -r "pattern" node_modules/@scope/package/`). VS Code search and ripgrep skip `node_modules` by default due to `.gitignore`, which leads to false "not found" conclusions. The code may be there — you're just not looking in the right place.

## Plans and Specs

Plans under `docs/superpowers/plans/` and specs under `docs/superpowers/specs/` are kept in the tree only while active — i.e. not yet implemented and not cancelled. Once a plan/spec has been fully implemented OR cancelled, delete the file. History lives in git; these directories hold only work in progress.
