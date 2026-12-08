# DWBOT portable package

1. Extract the complete ZIP to a folder you control. Do not run DWBOT from inside the ZIP.
2. Open the extracted `app` folder and double-click `run-dwbot.cmd`.
3. DWBOT stores local records under `%LOCALAPPDATA%\DWBOT\data` by default. Keep backups of records you need.

If DWBOT warns that it is running from a temporary folder, choose **No**, extract the complete ZIP to a permanent folder, and launch it there. Choose **Yes** only if you understand Windows may clear the temporary copy. The warning does not remove Windows security metadata from downloaded files.

## Windows security notices

This is a local development package signed with a self-signed certificate. The included `dev-signing.cer` is public-only; it does not contain the signing private key and does not make this publisher trusted on another PC. Do not import this development certificate into Root or Trusted People on a user's PC. Importing a self-signed root weakens local trust and does not guarantee Smart App Control approval.

If Microsoft Defender SmartScreen shows a warning and offers **More info → Run anyway**, that option applies only to that SmartScreen reputation warning and may be unavailable under your organization's policy. Smart App Control has no per-app bypass. It may block this package because a local self-signed certificate is not a publicly trusted publisher identity. Do not disable Smart App Control to run this development build.

This ZIP has not been tested on a clean Windows 11 Smart App Control Enforcement VM and is not a production release. Its signatures are trusted only on the developer profile where the self-signed certificate was installed.
