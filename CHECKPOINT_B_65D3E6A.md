# Windows installer acceptance for 65d3e6a — PASSED

2026-12-18 UTC. Candidate 65d3e6a2ccfc6e0e4381ab3247c968aa16b9cc9a on codex/organizer-log-review. No merge, push or release.

## Package
Pinned Node 26.15.0 ran scripts/windows-application-stage.js --runtime-stage runtime-root-verified --output application-stage-65d3e6a. scripts/build-windows-installer.ps1 built the unsigned 0.1.14 development installer in packaging/windows/dist/package-65d3e6a. The executable passed --verify-package. The payload digest matched the build log. No game data was bundled.

The manifest records worktreeDirty=true. The four existing edits were excluded. Of 440 staged src, scripts and config files, 438 matched HEAD after line-ending normalization. The two expected runtime transformations remove the synthetic mode branch from start.js and select Windows Credential Manager in runtime-credential-store.js. Both passed node --check. Tracked diff fingerprint stayed 70823ad78b67580beba3c41c8ac4fbe90865e66b.

## DWBOT-Win11-Clean
The guest ran check.ps1 and installed-smoke.mjs under isolated profile, registry and desktop paths. Guest root DW65D-d978c8b4. Both installer hashes matched. The check executed the embedded install and uninstall scripts against the actual payloads. It skipped the setup wizard, automatic first launch and AutoStart. The installed organizer server started on loopback with external requests disabled.

- Clean install and upgrade from 733e7f6 each verified the expected commit, all 1,167 file lengths and SHA-256 digests, startup HTTP 200 and restart HTTP 200.
- Both keep-data uninstalls removed the isolated program directory. Upgrade and removal preserved synthetic markers in DWBOT3/data, DWBOT3/backups and legacy DWBOT/data. Real user data was outside the test.
- Guest report ended in PASS. VirtualBox confirmed the temporary DW65D share was removed. Isolated guest fixtures remain.

## SHA-256 evidence
- .\packaging\windows\dist\package-65d3e6a\DWBOT-Setup-0.1.14-dev-x64.exe  C6130FDD76431B3643ADEFD4473B8F82F5739DB16D0944D32485825382574134
- .\packaging\windows\dist\application-stage-65d3e6a\application-stage-manifest.json  4BD7F5689C75CC72391BB40C4D59003D9E25862B58C51F82938E4B795468A454
- .\.tmp-test-db\verify65d3e6a\build.log  3C54A4AA585860C1BD83C36D3EA7C417BFFE1DB322399C609F47AAFC7CFF6739
- .\.tmp-test-db\verify65d3e6a\verify.log  AFA8EB743EEA8E75E490164AA91CD55F53A97AD371F09AED63192878F75DEFD5
- .\.tmp-test-db\verify65d3e6a\source-check.json  791E7F6CE56E3D16F767AFE1EE44D90411160DB5EC1286C7FC3786CA44815DB6
- .\.tmp-test-db\verify65d3e6a\prior.exe  3A31FC0296D39931F1933C3884651532E9990F4A6A3B35704097C707C681F216
- .\.tmp-test-db\verify65d3e6a\check.ps1  8C4E49110E2DD5BC3F0FE05210D4972DE06DAC0975D3FC2DB6797FF15942B948
- .\.tmp-test-db\verify65d3e6a\installed-smoke.mjs  4C0A3E25DBD12112B48FED4B8F439D1271DB3FC3B10C2AE8617EAA61F662929C
- .\.tmp-test-db\verify65d3e6a\result-DWBOT-CLEAN.log  83121F810925A7369086824DFB396E212688C8F06A34456220E3BA8F0EE1CA57
