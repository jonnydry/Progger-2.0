# Nightly headroom

`.github/workflows/headroom-nightly.yml` runs the full headroom sweep on a schedule and from **Run workflow**. When `tests/fixtures/headroom-worst.json` changes, the run commits that file and force-updates `bot/headroom-worst`, then opens or updates one pull request into `main`.

The push and the pull request use the Actions secret `HEADROOM_PR_TOKEN`. That secret is a fine-grained personal access token owned by someone with write access to this repository, so GitHub starts `ci.yml` on the bot pull request. The workflow token still posts commit status `headroom/nightly-verified` on the commit the run just created. The status is `success` when the re-render passed and `failure` when it did not. The status link opens that nightly run. The pull request body names the status and includes the same link.

`HEADROOM_PR_TOKEN` needs Contents read and write, and Pull requests read and write, on this repository only. Metadata read is included with every fine-grained token. The nightly job stops before it pushes when the secret is missing. It does not fall back to the workflow token. Store the personal access token itself. An installation token expires within an hour, so it cannot sit in this secret.

A changed fixture is still pushed when the re-render fails, so the failure status has that commit to land on. The sweep job stays red. When the fixture is unchanged, the run does not push and does not post a status. The workflow does not approve workflow runs and does not merge the pull request. `ci.yml` stays read-only.

After this workflow is on `main`, add `HEADROOM_PR_TOKEN`, then verify it by running Headroom with **Run workflow**. If the fixture changed, open the bot pull request and confirm `ci.yml` started and `headroom/nightly-verified` is on the head commit. The details link of that status should be that run. If the log says the worst cases were unchanged, there is no new commit and no new status.
