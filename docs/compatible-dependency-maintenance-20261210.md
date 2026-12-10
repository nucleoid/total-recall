# Compatible dependency maintenance — 2026-12-10

This lock refresh retains every direct dependency major/range and does not use
`--force`, overrides, source changes, database migrations or policy changes.
Production package.json dependency sections match the source baseline; deployed
scripts are newer, so keep the deployed package.json unchanged when deploying.

Supported runtime updates include MCP SDK 1.32.2, Express 5.3.0, pg 8.23.1,
tldts 7.6.6, stream-json 3.9.0 and compatible vulnerable transitive packages.
SDK 1.32.2 declares `@hono/node-server: ^1.19.9 || ^2.0.5`; npm selects 2.1.11
without a forced override. Production audit moves from 21 findings
(2 critical, 11 high, 8 moderate) to 7 (0 critical, 1 high, 6 moderate).

Residual high: Zod constrained-collection memory exhaustion, fixed in Zod 4.6.6+;
the supported direct major is currently 3. Residual moderate groups: cheerio's
css-what selector chain, and glob/minimatch. The audit suggests an incompatible
cheerio downgrade to 0.22.0, not a safe current-major fix; glob requires major 15.
Do not describe this result as zero vulnerabilities or force these transitions.
Other major-only updates (chokidar 6, dotenv 18) are outside this bounded patch.

Validation: TypeScript server compilation on an exact deployed source snapshot
plus the independently reviewed watcher identity overlay; 119 focused tests
pass, with zero skips. Coverage includes HTTP body/encoding limits, MCP session
binding and changed authority, auth revocation/expiry, OpenAPI contracts,
watcher transaction/real local PostgreSQL UUID and authority regressions, and
connector transforms/parsing. DB-provisioning integration suites were not an
acceptance gate: the initial broad selection lacked local DB fixtures and was
stopped. No tests used production credentials or wrote to production tables.

## Deployment contract

Prepare a clean complete dependency tree with `npm ci --ignore-scripts` from
the retained deployed package.json plus this lock. Use matching Linux x64,
Node 24.24.0/glibc 2.36 runtime (the prepared artifact matches these identities).
Keep operational developer tooling (`tsx`, TypeScript, esbuild and yaml):
maintenance CLIs and scheduled scripts may need it even when API code is compiled.
The artifact must contain only package-lock.json and node_modules, never dist,
watcher modules, environment, compose settings, service limits or credentials.

Check current production package.json, package-lock.json and hidden installed
node_modules lock against recorded preconditions before swapping. Back up and
retain the old lock and complete node_modules tree. Quiesce/recreate all services
sharing the dependency tree through the maintenance owner's established runtime
manifest; do not replace dependencies while old workers perform lazy imports.
Stage a sibling directory, verify checksums and npm ls, then rename/switch only
the dependency tree and lock with a rollback identity. Preserve every runtime
and model guard and the existing watcher overlay. No app rebuild or migration is
required: tested compiled app code is unchanged by this patch.

After recreating the affected topology, verify health, direct MCP discovery,
exact recall and a real attributed milestone store; check watcher progress and
logs, app errors and unchanged limits. If acceptance fails, restore retained old
node_modules and lock and recreate the same service topology. Do not delete the
old tree until all acceptance gates and ongoing health checks pass.
