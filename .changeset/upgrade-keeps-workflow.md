---

"dataflare-cli": patch
"dataflare-web": patch
---

`dataflare upgrade` and `dataflare ci` keep the branch and secret a generated `.github/workflows/glass.yml` uses when they rewrite it, so a workflow pointed at another token by hand keeps deploying. `--branch` and `--secret` still override them. Staging an upgrade for CI no longer needs `.glass/credentials.json`, so it works from a fresh clone; deploying from a laptop still needs it.
