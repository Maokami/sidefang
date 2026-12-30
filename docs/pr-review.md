# Review two commits on GitHub

Open **Actions → Sidefang proof review**. Check the full base and head commit IDs first. The [workflow](../.github/workflows/proof-review.yml) writes a job summary for `engine/` and uploads `sidefang-review.json` for seven days. It posts no comments and makes no edits.

## Read the changes

A reviewer might see these lines together.

```text
Head check  not-run (crate, assuming dependency contracts)
Unknowns    uncertain-answer-correspondence, unavailable-toolchain
Changed written answers (2)
  added  lookup/renamed
  removed  lookup/returns
Contract text changes (1 files)
- app/src/lib.rt:2  ensures { result ≡ x }
+ app/src/lib.rt:2  ensures { result < 256 }
```

The new clause permits any byte. Even a successful check of this head would leave the original guarantee open. A rename appears as a removal and an addition because [saved review](../proofReview.ts) matches by owner and field name. Duplicates, moves, unresolved inputs, unreadable proof fields and truncated inventories limit coverage. A default tactic can prove a crate with no individually readable answers. Generated obligations remain unknown and assumptions are outside this comparison.

The JSON schema tag is `sidefang.pr-review.v1`. It includes both commit IDs, the crate path, saved revisions, source comparison and unknowns, changed inputs, contract inventories, changed answers and a separate `verification` record. Contract text is matched in order by digest for display. The inventory includes unchanged clauses in affected files, with zero-based UTF-16 ranges, full digests and previews up to 512 code units. Summary lines use one-based line numbers. Treat strings from the contribution as data.

The report lists changes to repository BUILD files even if a rule became unreadable. The first 30 other changed paths include files outside the selected crate and can include dependency paths already represented by saved hashes. Inspect the full Git diff for build scripts, workflow changes, excluded files and anything beyond these limits. `app/` in saved paths stands for the selected crate.

## Reproduce locally

Build Sidefang from a trusted revision containing the [reporter](../tools/pr-review.ts) with Node 20 or newer.

```sh
npm ci --ignore-scripts --include=dev
npm run build
reporter="$PWD/dist/tools/pr-review.js"
```

From a trusted Git checkout with both commit objects, run the following with full commit IDs from the PR. No worktree switch is needed. The saved inputs come from the Git objects, so local edits are excluded.

```sh
GITHUB_STEP_SUMMARY="$PWD/review.md" node "$reporter" "$base" "$head" engine > review.json
```

The Markdown appends to the file if set. Replace `engine` with one repository-relative crate subdirectory. Use a trusted, isolated host with [the local theorem toolchain](guide.md#compiler-goals) if you want a fresh check of the saved head.

```sh
node "$reporter" "$base" "$head" engine --verify > checked.json
node "$reporter" "$base" "$head" engine --require-verified > required.json
```

The first command reports failed or unavailable verification as data. The second exits 1 unless the fresh head check verifies the crate assuming dependency contracts. A stale comparison discards its verdict. Invalid arguments or inability to produce output exit 2. A green source-only job means the reporter ran. Compare `verification.commit` with the intended head and read the coverage independently. Neither policy establishes that the old contracts still hold.

## Install and operate

The checked-in job runs on `pull_request` for opened, reopened and synchronized contributions to `main`. The target supplies npm dependencies, the reporter and the bundled Wasm. The workflow checks out the exact base and fetches the exact head as public Git objects without persisted credentials. The head supplies data only. The automatic job never invokes the theorem checker. No secrets, write permissions, reusable caches or code from PR files are required.

For another public repository, copy the workflow and select the target branch and crate. Keep the target checkout at the event base. Add a second checkout of `Maokami/sidefang` under a separate path, pinned to a reviewed full commit containing this reporter. Install and build only in that trusted directory. Run its compiled reporter from the target checkout, adjusting the reporter existence check and script path accordingly. Retain the full action pins, `contents: read`, disabled credential persistence and disabled package cache. Review pins before updating. There is no separate Marketplace action.

A `pull_request` can change its own workflow, so inspect the workflow diff and reproduce important results from a trusted checkout. This job is advisory. Keep [GitHub’s fork protections](https://docs.github.com/en/actions/reference/security/secure-use) and avoid a privileged event. A [merge conflict or approval requirement](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request) may prevent a run. On the initial PR that introduces the script, an older base has no trusted reporter. That run emits a small `missing-base-reporter` notice instead of a versioned report. Reject unrecognized or absent schema tags in automated consumers.

Budget one hosted Linux job with a five-minute timeout, checkout, npm install, TypeScript build and two temporary source exports. A new run for the same PR cancels the previous one. A local opt-in check adds one compiler invocation through the usual saved verification path.

The reporter reads Git SHA-1 commits, skips checkout filters, and exports regular `.rt`, `.antt`, `.rs`, BUILD, BUILD.bazel and antt-project.json files for the saved reader. Links, submodules, unsupported input paths, unavailable commits or oversized inputs yield unknown coverage. Exports are limited to 600 files, 1 MiB per file and 16 MiB per commit, with a 4 MiB limit per Git listing. The [saved reader](../analysis.ts) applies its own tighter crate limits. The Markdown preview clips after 32,000 code units. Reports over 1 MiB collapse to an explicit unknown result.
