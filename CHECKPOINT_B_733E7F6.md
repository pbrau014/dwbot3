# Checkpoint B Windows acceptance — PASSED

Candidate 733e7f639174205debff37e46f8fd097f33d5543 on codex/organizer-log-review. Built with scripts/windows-application-stage.js and scripts/build-windows-installer.ps1 using Node 26.15.0 and Python 3.15.2. The unsigned development installer passed --verify-package. The manifest reports worktreeDirty=true. Tracked application inputs matched HEAD. Policy edits were excluded.

DWBOT-Win11-Clean verified both installer hashes. The harness extracted and ran the install and uninstall scripts with isolated profile, desktop and registry paths. All 1,167 file sizes and SHA-256 hashes passed. Installed organizer health returned HTTP 200 on startup and restart. Direct test launch excluded wizard, automatic first launch and AutoStart.

Clean installation, keep-data uninstall, installation of 97e6f5e, upgrade and another keep-data uninstall passed. Synthetic markers survived in DWBOT3/data, DWBOT3/backups and legacy DWBOT/data. The temporary DW733 share was detached. Isolated guest fixtures remain.

## SHA-256 evidence
- .\packaging\windows\dist\package-733e7f6\DWBOT-Setup-0.1.14-dev-x64.exe  3A31FC0296D39931F1933C3884651532E9990F4A6A3B35704097C707C681F216
- .\.tmp-test-db\verify733\verify.log  8BB278AD91281A229603D2E17765F1CAABBBF95EB7D17E26B273B3C09F76FEDF
- .\.tmp-test-db\verify733\result-DWBOT-CLEAN.log  44A8BC4B1ADBD38FF5E2FA7650879E030E868EAD03F6AFBBBBE90A38DB74065B
- .\.tmp-test-db\verify733\check.ps1  4BF1D4B4823CA34670C82257491B2CCBFA2162986DA87749DDE1923E3D137838
- .\.tmp-test-db\verify733\installed-smoke.mjs  4C0A3E25DBD12112B48FED4B8F439D1271DB3FC3B10C2AE8617EAA61F662929C
