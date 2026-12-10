# DWBOT third-party notices — 0.1.14 compliance review

**Publisher display name:** dwbot
**Microsoft Store product:** https://apps.microsoft.com/detail/9NSSNWPV16DV (9NSSNWPV16DV)
**Store package identity:** dwbot.dwbot
**Status:** INCOMPLETE — not approved for production redistribution. A dedicated public source-release destination has been selected, but the release and complete corresponding-source materials have not yet been published or verified.

DWBOT includes separately licensed third-party software. The DWBOT project license does not replace the licenses or copyrights of these components. Preserve the original notices distributed with each runtime and dependency. The files under `licenses/` provide additional license texts; the runtime payload retains its original component license files.

## Windows image-processing stack

The historical verified Windows application stage includes Sharp 0.35.5 and @img/sharp-win32-x64 0.35.5 (Apache-2.0 and LGPL-3.0-or-later for the native package). The Sharp libvips 1.3.4 Windows build recipe selects the libvips 8.18.7 static-web Windows archive. This recipe is evidence of intended upstream provenance; exact native binary correspondence still requires verification.

The upstream native notice is preserved verbatim in `licenses/SHARP-LIBVIPS-UPSTREAM-NOTICES.md`. The libvips license is in `licenses/LIBVIPS-LICENSE.txt`. GPL and LGPL texts and MPL 1.1 are in `licenses/`.

| Component | Version | Upstream license identification |
|---|---|---|
| aom | 3.15.1 | BSD-2-Clause and AOM Patent License 1.0 |
| libarchive | 3.8.9 | BSD-2-Clause |
| cairo | 1.18.6 | LGPL-2.1 OR MPL-1.1 (implementation; auxiliary files vary) |
| cgif | 0.5.4 | MIT |
| libexif | 0.6.26 | LGPLv3 |
| expat | 2.8.5 | MIT |
| libffi | 3.8.0 | MIT |
| fontconfig | 2.18.3 | fontconfig license |
| freetype | 2.14.3 | FreeType License |
| fribidi | 1.0.17 | LGPLv3 |
| glib | 2.90.0 | LGPLv3 |
| harfbuzz | 14.5.0 | MIT |
| libheif | 1.23.5 | LGPLv3 |
| highway | 1.4.0 | Apache-2.0 OR BSD-3-Clause; specific file under CC0-1.0 |
| libimagequant | 2.4.1 | BSD-2-Clause, upstream fork |
| lcms | 2.19.1 | MIT |
| mozjpeg | 0826579 | zlib, IJG and BSD-3-Clause |
| pango | 1.58.2 | LGPLv3 |
| pixman | 0.46.4 | MIT |
| libpng | 1.6.58 | libpng license |
| proxy-libintl | 0.5 | LGPLv3 |
| librsvg | 2.63.2 | LGPLv3 |
| libtiff | 4.7.2 | libtiff license |
| libultrahdr | 2.0.2 | MIT |
| libvips | 8.18.7 | LGPLv3 |
| libwebp | 1.6.0 | BSD-3-Clause |
| libxml2 | 2.15.4 | MIT |
| zlib-ng | 2.3.3 | zlib-ng license |

The exact copyright notices, additional transitive dependencies and applicable license versions must be reconciled against the final staged binary set. This table does not replace those notices.

## Other bundled runtimes and dependencies

The historical application stage includes Node.js 26.13.1, CPython 3.15.2, Construct 2.10.70, lxml 6.1.3, PyCryptodome 4.4.0, wows-replay-parser 0.1.4, @img/colour 1.1.0, detect-libc 2.1.2 and semver 7.8.5. Preserve the original Node.js and Python runtime licenses and each installed package's original license notices. Versions must be reconciled again after any runtime security update.

The lxml wheel notices identify GNU libiconv under LGPL 2.1. The general lxml 6.1.3 upstream build configuration specifies libiconv 1.18, libxml2 2.14.6, libxslt 1.1.43 and zlib 1.3.2. The separate Windows configuration specifies libiconv 1.17.1, libxml2 2.11.9, libxslt 1.1.45 and zlib 1.3.2. The actual locked Windows extensions report compiled and loaded libxml2 2.11.9 and libxslt 1.1.45; the Windows prebuilt-library selection is release/cache dependent, and exact binary linkage is not yet established. This is a distinct corresponding-source and relinking review item.

## Corresponding source and modification rights

Original upstream sources and build materials are identified in `third-party/source-materials/provenance.json`. The repository currently preserves selected exact upstream build recipes and patches, not a complete corresponding-source archive. Source archives, distribution-specific copyright notices, relevant transitive source inputs, and materials needed to rebuild or relink the covered libraries must be collected and verified before production redistribution. **Planned corresponding-source release:** https://github.com/pbrau014/dwbot2/releases/tag/third-party-source-0.1.14 (not yet available; not an operative source offer). Production redistribution remains blocked until complete, verified source and applicable rebuilding/relinking materials are available at no charge.

**Source and licensing questions:** [dwbot.support@gmail.com](mailto:dwbot.support@gmail.com).

The public corresponding-source release, its actual downloadable archive assets and their SHA-256 digests must be verified before release. The URL alone is not evidence of compliance. The canonical stage also includes exact copies of the distributed Node.js and CPython license files under `licenses/NODEJS-LICENSE.txt` and `licenses/PYTHON-LICENSE.txt`; the build rejects a mismatch against the original runtime license files.

DWBOT must not impose restrictions inconsistent with applicable open-source licenses, including the rights to modify covered libraries and reverse engineer the combined work for debugging such modifications where required. A suitable replacement or relinking path and any required installation information must be established for each distribution, including the Store-signed MSIX. The MSIX signature does not itself establish license compliance.

## Rebuilding and replacement requirements

The source ledger records the exact Sharp/libvips build recipe and upstream patches. The librsvg 2.63.2 Cargo lock records 357 registry sources with SHA-256 checksums; the collection job is configured to cover every registry entry, including development and target-specific packages. This is a conservative source inventory, not evidence that all those packages are linked into the Windows DLL. The release archive lock, build feature selection, native inputs and actual binary correspondence still require review.

For LGPL-covered components in the native image stack, preserve the exact source, patches, build configuration and materials necessary to rebuild the linked libraries and the Sharp addon against modified compatible libraries. For lxml, reconcile the actual wheel linkage and supply the applicable source and relinking materials, including application source or object code where required. Retain the original copyright and license notices, including the applicable GPL and LGPL texts; a dependency name or generic license label is not a substitute for its notices.

The applicable terms must permit user modifications and debugging of those modifications as required by LGPLv2.1 section 6 and LGPLv3 section 4. Under LGPLv3 section 4(e), installation information is required where the conditions in GPLv3 section 6 apply. Review the actual distribution and applicable obligations. For signed MSIX, do not modify the installed protected package directory or claim a modified package retains the Store signature. Verify a lawful, usable replacement or relinking and execution path for each distribution before release. An unpackaged build is a candidate, not a demonstrated MSIX compliance solution.

License texts: https://www.gnu.org/licenses/lgpl-3.0.html and https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html. The current materials are incomplete and do not constitute a completed legal review.

## Retained exact upstream rebuilding inputs

The following additional files are preserved byte-for-byte at the upstream revisions in the source ledger:

- Sharp 0.35.5: `third-party/source-materials/sharp-0.35.5/src/binding.gyp` and `package.json` (upstream build configuration and native addon linking).
- lxml 6.1.3: `third-party/source-materials/lxml-6.1.3/setup.py` and `setupinfo.py` (extension build and native library configuration).
- libvips 8.18.7: `third-party/source-materials/build-win64-mxe-8.18.7/build/vips.mk` (upstream build recipe, used together with the retained container, plugins and patches).
- librsvg 2.63.2: `licenses/LIBRSVG-COPYING.LIB.txt` (original LGPL 2.1 license text from the locked upstream revision; retain applicable later-version terms where elected).

The collection at revision `0c7ccfc049cb16992ac439a1e251fbdb89662a81` verified all 357 Cargo registry archives and 30 of 32 native recipe archives. Fontconfig and libimagequant remain unavailable as verified pinned archives. The Rust artifact is partial source material, not a complete corresponding-source distribution. These build files do not replace the complete application and dependency source trees, native object materials where necessary, original per-component notices, or evidence of successful rebuilding, relinking and installation. All remain subject to the final distribution-specific acceptance review.

## Exact libimagequant fork materials

The copyright notices of the locked Lovell BSD-2-Clause libimagequant 2.4.1 fork are preserved in `licenses/LIBIMAGEQUANT-COPYRIGHT.txt`, with its original Meson configuration in `third-party/source-materials/libimagequant-2.4.1/meson.build`. Both correspond to upstream commit `9c6eca0f62c9fe63650c1f15e527bc94b280f4d2`. These exact files supplement, but do not substitute for, the original pinned source archive or final binary-to-source correspondence. The latest verified collection still contains only 30 of 32 native archives; complete corresponding-source and relinking acceptance remain outstanding.

## Additional release-tag license texts

Original release-tag license files are preserved under `licenses/`: `HARFBUZZ-COPYING.txt` (14.5.0), `LIBHEIF-COPYING.txt` (1.23.5), `LIBEXIF-COPYING.txt` (0.6.26), and `HIGHWAY-LICENSE.txt` (1.4.0). The exact tag commit and Git blob identities are recorded in the provenance ledger. HarfBuzz identifies additional subdirectory licenses; libheif distinguishes the library from sample applications and wrappers. Highway's original license text identifies dual licensing and an additional CC0 file. The retained libexif text is LGPL 2.1; applicable later-version election and individual source notices must be reconciled with the final binary. These top-level files do not establish complete per-file notice coverage or binary correspondence.

## Additional original license and rebuilding materials

The preserved release-tag or locked-commit license files now include `SHARP-LICENSE.txt` (0.35.5), `SEMVER-LICENSE.txt` (7.8.5), `DETECT-LIBC-LICENSE.txt` (2.1.2), `PYCRYPTODOME-LICENSE.txt` (4.4.0), `CONSTRUCT-LICENSE.txt` (2.10.70), `EXPAT-COPYING.txt` (2.8.5), and `AOM-LICENSE.txt` and `AOM-PATENTS.txt` (3.15.1). The AOM mirror commit and tree match the official AOM Gitiles release tag. These texts must be reconciled against the final installed binaries and all additional notices; this is not a complete per-file copyright review.

## Distribution-specific rebuilding and replacement sequence (acceptance pending)

Use an isolated build and a disposable unpackaged application copy. Do not write to live tournament state or the protected MSIX installation directory. Preserve the original application and runtime payload. Verify the exact shipped binary hashes, architecture, imported DLL names and exported interfaces before selecting the applicable LGPL mechanism.

1. For the Windows image stack, recover the complete verified source and toolchain for the locked libvips Windows MXE revision `ef19ca09af2453d127453d677c849ccb37cf5694`, MXE revision `c36160b231e66e1cbe032ed54aef7617e8b259da`, and Sharp/libvips revision `ebb95f8add54eee8bed840e3fb587e4cbec857d7`. Preserve the immutable base image identity, build flags, all patches and sources, including librsvg's registry crates. From the full upstream build tree use the documented `./build.sh vips-web -t x86_64-w64-mingw32.static` build invocation after verifying the selected base image and exact inputs. First reproduce the original DLL and compare its SHA-256 with the distributed DLL; then apply the user's source modifications and rebuild. The static-web configuration incorporates native libraries into libvips; replacing a stand-alone dependency DLL alone may not replace a statically linked component.
2. Sharp's retained Windows `binding.gyp` links the libvips import library `libvips.lib` and copies `libvips-42.dll`. For an ABI-compatible rebuilt DLL, verify the exports and actual addon imports; replace the DLL beside the installed Sharp native addon in the disposable copy, not in WindowsApps. For a changed interface, rebuild the Sharp addon from exact Sharp source using the rebuilt Windows libvips headers/import library and the pinned compatible Node headers, node-gyp, node-addon-api and MSVC toolchain. The upstream build entry point is `npm run build` (install/build.js), and `npm run package-from-local-build` populates the native npm package from src/build/Release. Retained upstream files identify these commands; the complete toolchain, local libvips development package configuration and successful execution still require verification. Install the rebuilt addon and its matching DLL together and preserve the original notices.
3. For lxml, first inspect the actual shipped extension PE imports and wheel metadata. If libiconv is statically linked, rebuild the lxml extension with the modified compatible libiconv and its dependent libraries. For Windows, use the separately retained historical candidate recipe and its libiconv 1.17.1, libxml2 2.11.9, libxslt 1.1.45 and zlib 1.3.2 sources; validate exact wheel provenance before treating them as corresponding inputs. Supply those verified source archives, complete lxml source and patches, exact compiler/Python ABI inputs, and static objects or source needed to relink. The retained setupinfo.py supports static compilation and explicit INCLUDE and LIBRARY configuration; use the upstream Windows buildlibxml.py and wheel workflow for the exact build environment. Install the resulting ABI-compatible wheel in the disposable Python runtime; verify imported extensions, versions and modified behavior. A generic pip reinstall is not proof of relinking.
4. For EXE, portable and standalone Reader distributions, identify which native modules each actually ships. Demonstrate that the modified compatible library or rebuilt extension is loaded in that distribution without relying on the original binary. Preserve user-data isolation, local-server binding and credential protections. Supply any required Combined Work source or object code and installation information under the applicable license terms.
5. For MSIX, the original Store signature cannot survive binary modification. Demonstrate a permitted installation/execution route for the modified combined work, with any required installation information, without weakening Store production signing or modifying the protected installed package. A developer-signed or unpackaged candidate is not accepted until the applicable license conditions and actual operation have been verified. Do not represent a modified package as Microsoft Store signed.

The above is a source-grounded engineering sequence, not a certified runnable recipe. The original source cache, complete toolchain, final import-table analysis, baseline reproduction, modified-library execution and distribution-specific installation acceptance remain outstanding. Production redistribution is not approved.

## Consolidated original notice evidence and executable linkage checks

The additional 36 original release-tag or locked-commit files under `licenses/` are indexed with exact upstream repository, revision, path, byte count and Git blob identity in the provenance ledger. They cover Node.js and CPython source-tree licenses, @img/colour, wows-replay-parser, cgif, FreeType, FriBidi, fontconfig, all eleven GLib LICENSES entries, Little CMS, libarchive, libffi, libpng, LibTIFF, libultrahdr, WebP including patent terms, both retained libxml2 versions, libxslt, mozjpeg, Pango, zlib and zlib-ng. Source-tree runtime licenses supplement the original distributed runtime notices; they are not substitutes. Mirror-tag notices still require reconciliation against the canonical source archives and final binary inventory. Exact separate Cairo, Pixman, GNU libiconv and proxy-libintl archive notices and libnsgif/transitive notices remain to be recovered and reconciled.

The native collection job now produces an independently labelled partial notice-evidence artifact from named license, copyright and patent members of individually SHA-256-verified archives. It does not release any incomplete native source archive collection, does not certify complete copyright coverage, and records skipped or failed extractions. A missing original archive remains a failed source gate. Per-file source headers, transitive and Rust notices, actual distribution-specific notices and source/binary correspondence require further reconciliation.

The read-only Node.js checker `scripts/verify-msix-linkage.mjs` runs on the compliance branch. Linux validates retained source bytes and original archive/lock identities. Windows inspects actual PE32+ import and export tables of the locked Sharp npm native addon and libvips DLL, checks imported libvips symbols against DLL exports, checks the staged runtime executable hashes and installed lxml wheel metadata/tag, and inventories lxml native extension and local DLL imports. Direct and delay imports are examined. Lack of a direct import is not proof of static linking. The check does not replace a baseline rebuild, actual modified-library execution or installation-information acceptance for any distribution, and its evidence applies to the prepared inputs rather than a final production package.

## Independently verified native and Rust notice evidence

The native notice artifact from workflow 48232799785 (artifact 16251390388) was independently downloaded and hashed. Its ZIP SHA-256 is `b579e757024fc0e3f3e61bdc0433b2fefc7824c3d4833b458870914e665cc07b`. All 121 notice members matched their receipt byte counts and SHA-256 values. Ten extraction errors remain explicitly recorded. Seven exact archive-derived files are now retained in licenses/: Cairo COPYING, Pixman COPYING, vendored libnsgif COPYING, GNU libiconv AUTHORS/COPYING/COPYING.LIB and proxy-libintl COPYING. The original pinned archive and member provenance is recorded separately from Git-sourced license texts. Cairo's original full LGPL/MPL texts and additional notices are in the verified partial artifact; not every artifact member is committed. Cairo's implementation permits LGPL 2.1 or MPL 1.1; final license election and per-file notices require review.

The Rust artifact 16250448915 was independently downloaded; its ZIP SHA-256 is `8b3ef713c6ddd5910998ad385a5e45e4b23d4f70a17fafc45c7ac955654633da`. The exact Cargo.lock Git blob identity matches the retained lock. All 357 registry crate bytes independently match the lock's SHA-256 checksums, with no missing or unexpected crates. A named-notice inventory identified 641 candidate members across 346 crates. Eleven crates lack a recognized named notice and require source/header and metadata review. The inventory does not prove which crate features or files are compiled into the distributed Windows binary. Both artifacts expire December 23, 2026 and are partial evidence, not a durable corresponding-source publication.

The first linkage-check run exposed two checker defects, not application regression failures: the source check rejected prior release-tag references, and the PE parser restricted imported module names to DLLs despite valid executable imports. These corrections retain strict original pin and byte checks and require a new CI execution before linkage acceptance.

## Verified linkage and remaining notice investigations

Workflow 48235348746 at `94adb56a3e909ef92906079fb9275a4859dbc69b` passed both the Linux provenance check (104 Git-sourced plus seven archive-derived files) and the Windows PE inspection. Sharp 0.35.5 dynamically imports 95 symbols from libvips-42.dll, all matched to its exports. The locked lxml cp315 Windows x64 wheel's seven native extensions have no observed direct or delay imports for separate libxml2, libxslt, libiconv or zlib DLLs. This confirms the inspected import boundary, not static linkage, modified-library execution, final distribution correspondence or LGPL installation acceptance. Windows regression: 1,270 passed, zero failed, 42 existing skips.

The newer native and Rust artifacts 16252351714 and 16251987083 were independently downloaded. All 123 extracted native notices and 357 Rust registry archives were independently rehashed; ZIP digests and the exact Cargo.lock match. The ten native extraction exceptions comprise nine upstream Git symlinks in librsvg and GLib, and Pixman AUTHORS. The collector now reads archive types, resolves only confined in-archive links, and records empty original AUTHORS separately from failed or missing license text; actual corrected execution is pending.

All eleven previously unclassified Rust notice entries now have crate-specific license and attribution evidence indexed in the ledger. Exact release-commit license texts for ANES, defmt-parser, mutants and source-matched difflib are retained, together with the WinAPI license texts (also present in the independently verified winapi 0.3.9 crate), the referenced MPL 2.0 text for selectors and the original librsvg-rebind license. The two WinAPI GNU support crates contain copyright headers referencing MIT and Apache 2.0; their version-specific source VCS correspondence remains unproven. Four older MIT crates (block, malloc_buf, objc-foundation and objc_id) identify Steven Sheldon as author but lack a full copyright/license notice in both their packaged files and matching release-tag trees. Author metadata must not be represented as a fabricated copyright statement. These remain explicit full-notice exceptions pending upstream clarification or other exact evidence. The SHA-256 verified Librsvg 2.63.2 source archive, all 357 locked registry crates and 12 workspace manifests establish that the only incoming external declarations for the Objective-C group are `locale_config` dependencies guarded by `cfg(target_os = "macos")`; every other incoming edge is internal to that group. The separate 410-package Cargo-C toolchain lock contains none of the group. Thus the four exceptions are not selected by the expected Windows dependency graph. This is a manifest-level applicability finding, not a historical compiled-binary attestation or final legal determination. All original crate archives and documented missing-notice evidence remain retained. The Rust collection job now separately captures named notices and crate metadata, and source/README evidence where named notices are absent. It does not decide compiled features or legal acceptance.

Complete copyright coverage and production redistribution remain unapproved. Both original missing archive checksums and all production compliance flags remain unchanged.

## Verified archive notice recovery and isolated replacement probe

Workflow 48238251404 at `c890ef8424bffc34bee5fb242aa788a4c47288bb` resolved all ten prior native extraction errors: nine confined internal symbolic links and the original empty Pixman AUTHORS member. The independently downloaded native notice artifact 16252716949 (ZIP SHA-256 `57c4271e653bb15646370d5bd2cdd66e6438dfab887189785ffb1e48f41596ef`) contains 133 notice files, all independently rehashed against its receipt, and all 30 archive receipt checksums match the original native pins. The empty AUTHORS record supplies no attribution; the original missing archives remain unavailable. Native source ZIP bytes were not part of the notice artifact.

Rust source artifact 16254025042 and Rust notice artifact 16251789833 were independently downloaded. Their ZIP digests, all 357 individual crates against the exact retained Cargo.lock, and all 1,030 notice/metadata/source members against both their receipt and the original crate contents match. The Rust notice inventory comprises 641 named notices and 389 metadata/source files. Eleven prior identification review records and the four full-notice exceptions are not legal acceptance. Neither temporary artifact is durable source publication.

Workflow 48238252155 passed Linux provenance (114 Git-sourced plus seven archive-derived files), Windows PE inspection (95 matching Sharp imports and seven lxml extensions), and Windows regression (1,270 passed, zero failed, 42 existing skips).

The CI-only `--windows-replacement` probe in the existing linkage checker now uses a new disposable LOCALAPPDATA copy of the locked Node executable, the required Sharp npm package tree and the existing DWBOT Sharp image transformer. Separate child processes load the exact original DLL, a same-size variant changing only the non-code PE COFF timestamp, and the restored original. The probe checks loaded module paths/hashes, all original import/export identities, PNG/JPEG image-transform results, invalid-input rejection, unchanged original-inventory rejection of the variant, full restoration and untouched original inputs. A separate lab inventory is never used for production packaging. The variant does not represent a source rebuild or a functional modification of the library. Actual execution of this probe is pending CI; the two missing original archive bytes, complete reproducible toolchain, functional source-modified library execution, and distribution-specific installation/relinking acceptance remain outstanding. No image/OCR hold, runtime pin, native archive pin or production integrity gate is changed.

## Four older MIT crate attribution records — investigation complete

All four records below are based on the packaged Cargo.toml in independently SHA-256-verified Rust source artifact 16253938536 (workflow 48240994027, exact Cargo.lock Git blob c78cf09e12e2a998a5ffdb4528772f95b414d73c). All 357 registry archives were independently rehashed. The four packaged file inventories and immutable upstream recursive Git trees were inspected. None contains a separate copyright or license file; inspection of the packaged text found MIT declarations but no full copyright statement or MIT permission notice. Each manifest declares `authors = ["Steven Sheldon"]` and `license = "MIT"`. This is author attribution, not a verified copyright holder or year.

| Crate and version | Exact Cargo description | Manifest repository | Dependencies |
|---|---|---|---|
| block 0.1.6 | Rust interface for Apple's C language extension of blocks. | http://github.com/SSheldon/rust-block | No regular dependencies; dev: objc_test_utils 0.0, path test_utils |
| malloc_buf 0.0.6 | Structs for handling malloc'd memory passed to Rust. | https://github.com/SSheldon/malloc_buf | libc >= 0.1, < 0.3 |
| objc-foundation 0.1.1 | Rust wrapper for Objective-C's Foundation framework. | http://github.com/SSheldon/rust-objc-foundation | block 0.1; objc 0.2; objc_id 0.1 |
| objc_id 0.1.1 | Rust smart pointers for Objective-C reference counting. | http://github.com/SSheldon/rust-objc-id | objc 0.2.4 |

- **block-0.1.6**: upstream revision `47178790cfc9d4a8b092051d8b413b78bd31254a`; packaged Cargo.toml SHA-256 `24df2f33b48c9e756a4f864f882c1ab07a159b6c2b790f45af2e8162499b6719`; 4 packaged regular files, 13 upstream blobs. All four packaged files match upstream blobs. Original upstream Cargo.toml retained at `third-party/source-materials/rust-attribution/block-0.1.6/Cargo.toml`.
- **malloc_buf-0.0.6**: upstream revision `a7811e5f4c6f9685dd57ad9bfe34e9bf6b0ba4f9`; packaged Cargo.toml SHA-256 `d87624d9d117489bd49dbaeb70077a0721e00ac2a76eb371faec818a92da5661`; 2 packaged regular files, 3 upstream blobs. src/lib.rs matches upstream blob. Published manifest differs from Git manifest; both declare the same author, name, version, license and libc dependency. Packaged manifest also declares exclusion of .gitignore. Original upstream Cargo.toml retained at `third-party/source-materials/rust-attribution/malloc_buf-0.0.6/Cargo.toml`.
- **objc-foundation-0.1.1**: upstream revision `0c157a59b7931430ed5ac7839381470b0c516d3c`; packaged Cargo.toml SHA-256 `27c851b122617cfbf263603bcf05d637aaddbc87c12c2e78f8f91675739928a8`; 12 packaged regular files, 13 upstream blobs. All 12 packaged files match upstream blobs. Original upstream Cargo.toml retained at `third-party/source-materials/rust-attribution/objc-foundation-0.1.1/Cargo.toml`.
- **objc_id-0.1.1**: upstream revision `6527cdf28fef2b155c67c1681f548ecfd794003c`; packaged Cargo.toml SHA-256 `7d444ee847aa9b34cbe6cddeaf4001b28be86b28c2855e09c2e7fbfa797a66dd`; 5 packaged regular files, 5 upstream blobs. Cargo.toml.orig and all three source/README files match upstream blobs; generated Cargo.toml has distinct identity. Original upstream Cargo.toml retained at `third-party/source-materials/rust-attribution/objc_id-0.1.1/Cargo.toml`.

The exact packaged [package] metadata, dependencies and manifest identities are retained in the provenance ledger. The four attribution investigations are closed as documented absence, not as recovered full original notices. No copyright statement or date was invented, and no generic MIT text was represented as an original release notice. The absence of supplied notices, applicability of these crates to actual compiled/distributed binaries, and complete legal review remain unresolved; complete copyright coverage is not certified.

## Successful isolated DLL replacement execution

Workflow 48240994099, Windows job 148087730994, at `efba8a5a60c6262b778207c32dfbbe8567c7083f` passed all 66 image executions (22 per process), six negative-input checks, all 95 Sharp imports, absolute loaded-module path and hash checks, original-inventory rejection of the changed DLL, restoration, original-input hash checks and disposal of the isolated 125-file payload. Original and restored libvips SHA-256: `06dab07cc386748513337a31672b1d5269fbc770a14ff403080575665bf0813f`; metadata-only variant SHA-256: `2db227ec8c98de3f7be25461cf0be7c9352588454c966fd9629ca6dcea3b847f`. The baseline regression was 1,270 passed, zero failed, 42 existing exclusions. This passes the metadata-only binary replacement experiment; functional source-modified library rebuilding and execution, final binary correspondence and all distribution-specific installation acceptance remain outstanding. No canonical integrity check, hold or archive pin was changed.

## December 9 security release and original archive recovery

The upstream libvips Windows maintainer supplied original checksum-matching endpoints and a reproducible build receipt in https://github.com/libvips/build-win64-mxe/issues/109#issuecomment-7546196315. The fontconfig and libimagequant original archive SHA-256 values are unchanged; their acquisition endpoints are updated in the provenance ledger. The reported DLL SHA-256 matches the observed DWBOT libvips-42.dll. The reported reproduction pins the base image tag sha-d759095 (Dockerfile commit d75909568436607fbfd73ca8da400a5553926281), upstream v8.18.7, and source date epoch 1790422492; it uses the original recipe with the alternate checksum-addressed libimagequant URL. Independent archive collection, immutable image digest and actual independent baseline/modified rebuild remain required.

Node.js 26.15.0 is the December 9, 2026 security release (https://nodejs.org/en/blog/release/v26.15.0/). The official release announcement supplies signed checksums for the Windows ZIP, node.exe and source archive. The existing 26.13.1 runtime remains pinned for the present verification only, until independent release-key signature and byte verification succeeds. The exact 26.15.0 source LICENSE is retained separately under third-party/source-materials/node-26.15.0; it does not replace the distributed 26.13.1 runtime license. Production security acceptance remains blocked pending the authenticated update and full regression/staging verification.

The integrated workflow 48246236393 passed 1,270 regression tests and verified a fresh 1,173-file canonical stage. It failed preflight at the physical branding output parent guard. The caller now creates the temporary directory below the resolved physical LOCALAPPDATA parent on Windows, retaining strict branding path validation. The next CI attempt also compares two independently generated branding inventories. Windows Server 2025 reported a valid appcert.exe version 10.0.26100.9457, but is not a verified Windows 11 client certification host. No installed persistence or certification result is claimed.

## December 9 consolidated source and relinking evidence (supersedes earlier pending-status statements)

The exact 32 native and 357 Rust original archives (389 total) were collected and reconciled in workflow 48388771722, jobs 148607782113 and 148608281289. Artifact 16329585436, 193092479 bytes, SHA-256 852dc2e4d2ffeac31435b6e6aac947f1ff3a5cc28ebe2c039bb2b97b1164d36a, was independently downloaded and all archive bytes checked against the embedded receipts and locked Cargo registry checksums. The same size and digest were confirmed on GitHub draft release 474515642 asset 857426636. Draft storage is not verified public availability or proof of complete corresponding source.

The original libvips-42.dll was reproduced bit-for-bit (SHA-256 06dab07cc386748513337a31672b1d5269fbc770a14ff403080575665bf0813f). Three independent source-modified library builds and Windows laboratory executions (runs 48396091161, 48402701379 and 48405867098) produced the identical modified DLL SHA-256 0fdded0183ae41fdc2cf2c57fa9fa762b8cc43fdd8a4b8ab70ec9dceae4835e7, with 95 compatible imports, 66 image executions per run, original-inventory rejection, restoration and unmodified original inputs. The isolated source modification gate has passed; final distribution installation and relinking have not.

Original Cairo AUTHORS, LGPL 2.1, MPL 1.1 and auxiliary COPYING texts, and AOM AUTHORS and auxiliary third-party notices, are now retained in licenses/ with exact archive member identity, byte count and digest in provenance.json. AOM LICENSE and PATENTS match their original archive members. These additional notices do not establish compiled dependency applicability. Full per-file notice review remains outstanding.

Expanded source artifact 16335292252 contains 21 repository snapshots, one official Node source archive and four original PyPI source distributions. Independent checks reproduced all 21 Git trees and 76853 tracked blobs, and matched all 26 archive lengths and SHA-256 digests. Actual Windows runtime verification (run 48406508666, job 148674797065) observed Python 3.15.2, lxml 6.1.3, compiled and loaded libxml2 2.11.9 and libxslt 1.1.45, OpenSSL 3.5.9, SQLite 3.53.4 and mpdecimal 4.0.0. This confirms candidate version correspondence, not exact static-linkage or build proof. The same run passed 1270 tests, zero failures, 42 existing exclusions, and reconciled 1185 unsigned MSIX payload files. The Reader source review indicates a narrower Node-only runtime; final package inventory and event-specific Node notice inclusion require separate reconciliation. Public complete corresponding source, full legal acceptance, distribution-specific relinking and Windows 11 installed certification remain open. No production publication or signing is authorized by these receipts.

## Additional Windows replay-runtime source notices and build-toolchain evidence

The exact expanded source artifact 16335292252 was rehashed and all eight relevant enclosed archive hashes and sizes matched. Seventeen original source notice members from the four PyPI source distributions and four Windows native source candidates were reconciled to fifteen retained license files, including eight newly retained original notices. Two libcharset members duplicate the corresponding libiconv notice bytes. This is source notice preservation, not proof that every candidate or PyCryptodome auxiliary native component was compiled into the installed wheel. The existing source verifier checks each retained notice's byte count, SHA-256, Git blob and association with its separately verified source archive.

The build-toolchain collection (workflow 48423573829, job 148731059603, artifact 16343504134) independently passed all twelve original recipe archive hashes and the exact cargo-c release lockfile. The ZIP contains fourteen entries and has SHA-256 ae47e3ee2b7ebe8222593183704be3cc842f8b1783eb236cb0cea9356b3bd4f3 (475672190 bytes). The lockfile contains 410 distinct registry identities; 132 match independently rehashed archives already in the original librsvg collection, leaving 278 further build-tool registry identities without overlapping checksum conflicts. General build-tool availability is distinct from the legal scope of redistributed library source. Exact compiled applicability, complete toolchain bootstrap closure and final distribution relinking remain open.

### December 9 lxml source-modified reconstruction evidence

Windows CI run 48435094360, job 148772560128, successfully rebuilt the four Windows native source candidates with one MSVC v143 compiler (14.44.35207), then built baseline and source-modified lxml 6.1.3 wheels. The verified baseline and modified builds matched the original runtime version and feature observations, ordinary Windows-1252 XML parsing, XSLT and objectify behavior. The modified libiconv accepted the laboratory-only encoding alias; the original and restored wheel rejected it. All original inputs remained unchanged. The isolated profile was removed. Artifact 16350305227 (3344 bytes, SHA-256 b06f4f2b2ddf7e567f4116163b2f9f9baeb6ccf2dd87d27e4ab8de9214db2ac9) and its exact patch were independently rehashed. This is successful source-modified static relinking against rebuilt candidate libraries, not proof that the historical PyPI wheel was built using those exact sources. Its seven native extension hashes and wheel hash differ from the rebuilt baseline; exact binary correspondence remains unresolved and the distributed runtime lock remains unchanged. The Reader builder now preserves the verified bundled Node.js notice and application license in both package layouts, subject to actual distribution verification. Unsigned installer, portable and MSIX payload experiments do not establish signed or installed package acceptance. Complete corresponding source, public asset availability, compiled attribution and final legal review remain open.

## CPython 3.15.2 Windows runtime license assembly and binary evidence

The original historical Windows stage (workflow 47998613420, artifact 16141566107, ZIP SHA-256 `5f9824d08fad5dc1dfbbfe98cd02fa7aaff951d18a51d2c4192b7482b4070210`) contains `python/LICENSE.txt`, 35,407 bytes, SHA-256 `935cf13e19f8c31b497d20b05d73623431a226b230c3599bc30fa3348979bc68`. At CPython commit `5e58eaad7c58df58dfa8ea549c87996e01dd1077`, `PCbuild/regen.targets` assembles the CPython license, Microsoft Distributable Code terms, Bzip2, Libffi, Zstandard, OpenSSL, and conditional Tcl and Tk notices; `PC/layout/main.py` copies the result into the Windows layout. The historical aggregate was independently reproduced byte-for-byte from these eight inputs using CRLF conversion for the first two source texts and a CRLF separator after every input. The OpenSSL, Tcl and Tk input bytes recovered from the historical aggregate match the exact upstream binary-dependency Git blobs. The ledger records all eight offsets, lengths, source identities and digests. This closes historical license-assembly identification, not full notice coverage or release approval.

| Component | Build applicability and notice disposition |
|---|---|
| CPython core and Microsoft Distributable Code | Both exact assembly inputs match the historical aggregate. Preserve the original runtime notice unchanged, including Microsoft's redistribution restrictions. |
| Bzip2 1.0.8 | `_bz2.pyd` compiles Bzip2 sources; exact source license is in the historical aggregate. |
| Libffi 3.4.4 | `_ctypes.pyd` uses the external library; historical `libffi-8.dll` matches the pinned upstream binary Git blob exactly. The CPython dependency's original notice is in the aggregate; the separately retained libffi mirror notice supplements it. |
| OpenSSL 3.5.9 | Historical `libcrypto-3.dll` and `libssl-3.dll` exactly match their upstream binary blobs. The aggregate contains the exact binary-dependency license and matches the source license after whitespace normalization. Preserve applicable source notices and Apache-2.0 terms. |
| SQLite 3.53.4 | CPython builds `sqlite3.dll` from the amalgamation and references it from `_sqlite3.pyd`; the retained `sqlite3.h` contains the public-domain declaration. Source correspondence for the exact historical DLL is not independently reproduced. |
| Mpdecimal 4.0.0 | Directly compiled into `_decimal.pyd`; exact source copyright and disclaimer absent from the original aggregate. Retain `licenses/MPDECIMAL-4.0.0-COPYRIGHT.txt` and the original documentation copyright file. |
| XZ/liblzma 5.8.1.1 | The upstream project links static liblzma into `_lzma.pyd`. The 0BSD text occurs in the aggregate (including Python documentation's own 0BSD text); the assembly target does not list XZ separately. Retain `licenses/XZ-5.8.1.1-0BSD.txt` and `licenses/XZ-5.8.1.1-COPYING.txt`. GPL/LGPL terms for other XZ components are not automatically applicable to liblzma. |
| Zstandard 1.5.7 | `_zstd.pyd` compiles Zstandard sources. Exact BSD license occurs in the aggregate; this is the library's BSD licensing path. |
| Zlib-ng 2.2.4 | The Windows core project links zlib-ng; the exact source license is absent from the original aggregate. `licenses/ZLIB-NG-LICENSE.txt` matches the original dependency license blob. The observed `1.3.1.zlib-ng` API version alone does not identify the complete compiled source. |
| Tcl/Tk and LibTomMath | Tcl and Tk notices are in the original aggregate, even though their separate runtime DLLs are not identified in the historical stage. The signed historical `libtommath.dll` matches the upstream unsigned DLL after removing the appended 14,048-byte certificate table and zeroing only the PE security directory and checksum. Preserve the original signed bytes and supplemental `licenses/LIBTOMMATH-LICENSE.txt`; runtime necessity is not established. |
| Expat | The upstream `pyexpat.vcxproj` directly includes vendored Expat source. The original Expat notice is not in the aggregate, and `licenses/EXPAT-COPYING.txt` has the exact same Git blob as CPython's vendored `Modules/expat/COPYING`. |
| HACL* and KaRaMeL | The core project compiles HACL* hash/HMAC source files. The original aggregate does not include their specific attribution. The notice below is transcribed from the exact retained CPython source headers. The KaRaMeL headers identify INRIA and Microsoft Corporation and Apache-2.0/MIT licensing. Complete transitive/per-file applicability remains subject to review. |

The historical Python payload has 94 inspected native PE files. Thirty-two carry CodeView RSDS records. The ledger records each actual file's byte count, SHA-256, linker version, PDB basename, GUID and age. The linker-version counts are 14.51 (81), 14.50 (2), 14.44 (9), 14.34 (1), and 14.0 (1). Embedded PDB identifiers are not downloaded PDBs, signed build attestations, proof of historical compiler executable identity, or bit-for-bit rebuild evidence. Eight external dependency commit snapshots have been retained and their license members independently reconciled; official tag-archive byte reconciliation and complete binary correspondence remain open.

### HACL* and KaRaMeL retained attribution

The following MIT text is present as a leading notice in 33 C/header files of the exact retained `Modules/_hacl` tree (comment decoration removed; original copyright years and text preserved):

MIT License

Copyright (c) 2016-2022 INRIA, CMU and Microsoft Corporation
Copyright (c) 2022-2023 HACL* Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Seven KaRaMeL headers additionally carry this attribution: Copyright (c) INRIA and Microsoft Corporation. All rights reserved. Licensed under the Apache 2.0 and MIT Licenses. The complete Apache-2.0 license is retained in `licenses/APACHE-2.0.txt`; the MIT permission and disclaimer are reproduced immediately above. Seven other HACL directory C/header files have no recognized leading notice, which is not a finding that they are unlicensed. CPython's refresh script identifies HACL* revision `8ba599b2f6c9701b3dc961db895b0856a2210f76`: all 44 copied source files correspond to that revision (26 unchanged Git blobs and 18 exactly reproduced refresh transformations), and the three remaining files are CPython-specific wrappers or symbol namespace declarations. Two wrappers are macOS-only; the namespace header is used by the copied files. The exact upstream Apache-2.0 and generated-distribution MIT license texts are retained in `licenses/HACL-STAR-APACHE-2.0.txt` and `licenses/HACL-STAR-DIST-MIT.txt`. The source-origin reconciliation does not establish historical compiler identity, bit-identical binaries, or final transitive attribution and legal acceptance.

The original CPython aggregate is never overwritten or substituted by these supplemental notices. Historical assembly reproduction and upstream binary identity for the three matching DLLs do not certify the notice completeness of current EXE, Portable or MSIX distributions. The Node-only Reader does not redistribute the Python payload under its intended package contract; actual final inventory verification is required. Complete corresponding source and legal acceptance remain open.

## Historical lxml 6.1.3 binary correspondence — explicitly open

The actual upstream wheel release is `lxml-6.1.3-1`, commit `f9e4999ef79e1caa369f84cece0bdaf19a1ef550`, tree `8b60f7360b30d8c1233a872b6132783f890efa53`. Upstream successful workflow 33619264082, Windows cp315-win_amd64 job 100212457103, published wheel asset 541196836 with SHA-256 `33cadd956b667997e4de1635fce9541f2e8ede2038fcde8cf55aa14d571d1bad`, matching the locked wheel; source asset 647470612 SHA-256 `45222d94ddd511536f3b2f7d9deae3b2339b4ce0f075f1ca25703b07cad9dd21` matches the retained source distribution. The final source revision restricts Cython to versions >=3.2.9 and <3.3. The original workflow logs are unavailable (HTTP 410); no build-provenance attestation or exact historical compiler identity has been verified.

Laboratory artifact 16354126696, SHA-256 `96b3f02ed1751dfb83a62151585ca428c126f192127c55f5a1a824ab3fefd7d8`, records successful source-modified static relinking against rebuilt Libiconv 1.17.1, Libxml2 2.11.9, Libxslt 1.1.45 and Zlib 1.3.2 with MSVC 14.44.35207. The modified wheel accepts the lab-only encoding alias and original/restored wheels reject it. The original seven extension hashes were also independently matched to the historical application stage. The original inputs were preserved, but the rebuilt baseline wheel and all seven baseline extensions differ in SHA-256 from the original wheel. The retained historical static-library assets were verified by CI but the experiment linked the rebuilt candidate libraries rather than those historical static libraries. Functional relinking is verified; exact historical wheel correspondence is not verified. This unresolved gate cannot be converted into a passing claim by publication of a source bundle or by a successful unsigned distribution test. The runtime lock is unchanged. Complete source, installed distribution and legal acceptance remain open.
