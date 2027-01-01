<#
.SYNOPSIS
  Regenerates the GitHub Pages frontend (docs/) from the HTML/CSS/JS source files.

.DESCRIPTION
  Re-run this whenever the UI source (e.g. OneDrive\PPB\Web) changes.
  Generated (overwritten) files:
    docs/index.html, docs/css/styles.css, docs/js/app.js, docs/assets/logo.webp
  Hand-maintained (never overwritten):
    docs/js/api.js, docs/js/config.js, docs/js/supabase-backend.js,
    docs/js/supabase-exams.js, docs/js/drive-storage.js,
    docs/js/tuition-invoice.js, docs/js/exam-pdf-export.js, docs/.nojekyll

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File tools\build-from-apps-script.ps1
  powershell -ExecutionPolicy Bypass -File tools\build-from-apps-script.ps1 -SourceDir "D:\other\Web"
#>
param(
  [string]$SourceDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'src'),
  [string]$RepoRoot  = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = 'Stop'
$Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Read-Text([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { throw "Missing source file: $path" }
  $t = [System.IO.File]::ReadAllText($path, $Utf8NoBom)
  if ($t.Length -gt 0 -and $t[0] -eq [char]0xFEFF) { $t = $t.Substring(1) }
  if ($t.Length -eq 0) { throw "Source file is empty (OneDrive not synced?): $path" }
  return $t
}
function Write-Text([string]$path, [string]$text) {
  $dir = Split-Path -Parent $path
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  [System.IO.File]::WriteAllText($path, $text, $Utf8NoBom)
}
function Strip-Wrapper([string]$text, [string]$tag, [string]$name) {
  $open  = [regex]::new('^\s*<' + $tag + '>\s*\r?\n')
  $close = [regex]::new('\r?\n\s*</' + $tag + '>\s*$')
  if (-not $open.IsMatch($text) -or -not $close.IsMatch($text)) {
    throw "$name is not wrapped in a single <$tag>...</$tag> block; update the build script."
  }
  $text = $open.Replace($text, '', 1)
  return $close.Replace($text, "`r`n", 1)
}

$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$docs    = Join-Path $RepoRoot 'docs'
Write-Host "Source : $SourceDir"
Write-Host "Repo   : $RepoRoot"

# ---------------------------------------------------------------- frontend
$index      = Read-Text (Join-Path $SourceDir 'Index.html')
$styles     = Read-Text (Join-Path $SourceDir 'Styles.html')
$statusView = Read-Text (Join-Path $SourceDir 'StatusView.html')
$loginView  = Read-Text (Join-Path $SourceDir 'LoginView.html')
$clientCore = Read-Text (Join-Path $SourceDir 'ClientCore.html')

# Styles.html -> css/styles.css
Write-Text (Join-Path $docs 'css\styles.css') (Strip-Wrapper $styles 'style' 'Styles.html')

# ClientCore.html -> js/app.js (+ extract embedded default logo)
$appJs = Strip-Wrapper $clientCore 'script' 'ClientCore.html'
$logoRx = [regex]::new("(var DEFAULT_EMBEDDED_LOGO_DATA_URL =\s*)'data:image/webp;base64,([A-Za-z0-9+/=]+)';")
$m = $logoRx.Match($appJs)
if (-not $m.Success) { throw 'Could not find DEFAULT_EMBEDDED_LOGO_DATA_URL in ClientCore.html.' }
$logoBytes = [Convert]::FromBase64String($m.Groups[2].Value)
$assetsDir = Join-Path $docs 'assets'
if (-not (Test-Path $assetsDir)) { New-Item -ItemType Directory -Force -Path $assetsDir | Out-Null }
[System.IO.File]::WriteAllBytes((Join-Path $assetsDir 'logo.webp'), $logoBytes)
$appJs = $logoRx.Replace($appJs, ($m.Groups[1].Value -replace '\$', '$$$$') + "'assets/logo.webp';", 1)
$appJs = "/* GENERATED from Apps Script ClientCore.html by tools/build-from-apps-script.ps1 - do not edit by hand. */`r`n" + $appJs
Write-Text (Join-Path $docs 'js\app.js') $appJs

# StatusView (+ LoginView splice, mirroring includePartial_ in Code.gs)
$loginIncludeRx = [regex]::new("<\?!=?\s*includePartial_\(\s*['""]LoginView['""]\s*\);?\s*\?>")
$statusHasModal = $statusView.Contains('id="modal-login"')
$loginHasModal  = $loginView.Contains('id="modal-login"')
if ($statusView.Contains('includePartial_')) {
  $replacement = if ($statusHasModal) { '' } elseif ($loginHasModal) { $loginView } else { '' }
  $statusView = $loginIncludeRx.Replace($statusView, { param($x) $replacement })
} elseif (-not $statusHasModal -and $loginHasModal) {
  $statusView = $loginView + "`r`n" + $statusView
}

# Minify CSS & JS into *.min.css / *.min.js (external .map source maps are opt-in via --sourcemap)
$minifyScript = Join-Path $PSScriptRoot 'minify-assets.mjs'
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
if (-not $nodeExe) {
  $desktopNode = 'C:\Users\Nitro\OneDrive\Desktop\node.exe'
  if (Test-Path -LiteralPath $desktopNode) { $nodeExe = $desktopNode }
}
if (-not $nodeExe) { throw 'Node.js binary not found for minification.' }
& $nodeExe $minifyScript
if ($LASTEXITCODE -ne 0) { throw "Asset minification failed with exit code $LASTEXITCODE" }

# Index.html -> index.html (resolve scriptlets statically)
function Get-ShortAssetHash([string]$AssetPath) {
  if (-not (Test-Path -LiteralPath $AssetPath)) { return "1" }
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.IO.File]::ReadAllBytes($AssetPath)
    $hashBytes = $sha.ComputeHash($bytes)
    return ([System.BitConverter]::ToString($hashBytes).Replace('-', '').ToLowerInvariant()).Substring(0, 8)
  } finally {
    $sha.Dispose()
  }
}

$stylesHash    = Get-ShortAssetHash (Join-Path $docs 'css\styles.min.css')
$iconsCssHash  = Get-ShortAssetHash (Join-Path $docs 'css\pb_icons_and_animations.min.css')
$notifyCssHash = Get-ShortAssetHash (Join-Path $docs 'css\pb_notifications.min.css')
$cmaCssHash    = Get-ShortAssetHash (Join-Path $docs 'css\pb_cma_cbt.min.css')
$easCssHash    = Get-ShortAssetHash (Join-Path $docs 'css\pb_exam_analytics.min.css')
$bootEarlyHash = Get-ShortAssetHash (Join-Path $docs 'js\boot-early.min.js')
$pbUtilsHash   = Get-ShortAssetHash (Join-Path $docs 'js\pb-utils.min.js')
$iconsJsHash   = Get-ShortAssetHash (Join-Path $docs 'js\icons.min.js')
$notifyJsHash  = Get-ShortAssetHash (Join-Path $docs 'js\pb_notifications.min.js')
$configHash    = Get-ShortAssetHash (Join-Path $docs 'js\config.min.js')
$driveHash     = Get-ShortAssetHash (Join-Path $docs 'js\drive-storage.min.js')
$sbBackendHash = Get-ShortAssetHash (Join-Path $docs 'js\supabase-backend.min.js')
$sbExamsHash   = Get-ShortAssetHash (Join-Path $docs 'js\supabase-exams.min.js')
$examPdfHash   = Get-ShortAssetHash (Join-Path $docs 'js\exam-pdf-export.min.js')
$easJsHash     = Get-ShortAssetHash (Join-Path $docs 'js\exam-analytics-studio.min.js')
$cmaJsHash     = Get-ShortAssetHash (Join-Path $docs 'js\cma-exam-module.min.js')
$tuitionInvHash = Get-ShortAssetHash (Join-Path $docs 'js\tuition-invoice.min.js')
$apiHash       = Get-ShortAssetHash (Join-Path $docs 'js\api.min.js')
$appHash       = Get-ShortAssetHash (Join-Path $docs 'js\app.min.js')

$tagStyles = "<?!= includePartial_('Styles'); ?>"
$tagStatus = "<?!= includePartial_('StatusView'); ?>"
$tagCore   = "<?!= includePartial_('ClientCore'); ?>"
foreach ($t in @($tagStyles, $tagStatus, $tagCore)) {
  if (-not $index.Contains($t)) { throw "Index.html no longer contains expected tag: $t" }
}
$index = $index.Replace($tagStyles, (@(
  "<link rel=`"stylesheet`" href=`"css/styles.min.css?v=$stylesHash`" />",
  "    <link rel=`"stylesheet`" href=`"css/pb_icons_and_animations.min.css?v=$iconsCssHash`" />",
  "    <link rel=`"preload`" as=`"style`" href=`"css/pb_notifications.min.css?v=$notifyCssHash`" />",
  "    <link rel=`"stylesheet`" href=`"css/pb_notifications.min.css?v=$notifyCssHash`" media=`"print`" data-pb-async-css=`"1`" />",
  "    <link rel=`"preload`" as=`"style`" href=`"css/pb_cma_cbt.min.css?v=$cmaCssHash`" />",
  "    <link rel=`"stylesheet`" href=`"css/pb_cma_cbt.min.css?v=$cmaCssHash`" media=`"print`" data-pb-async-css=`"1`" />",
  '    <noscript>',
  "      <link rel=`"stylesheet`" href=`"css/pb_notifications.min.css?v=$notifyCssHash`" />",
  "      <link rel=`"stylesheet`" href=`"css/pb_cma_cbt.min.css?v=$cmaCssHash`" />",
  '    </noscript>'
) -join "`r`n"))
if (-not $statusView.Contains('<!-- PB_BOOT_EARLY_SCRIPT -->')) {
  throw 'StatusView.html is missing expected <!-- PB_BOOT_EARLY_SCRIPT --> marker.'
}
$statusView = $statusView.Replace('<!-- PB_BOOT_EARLY_SCRIPT -->', "<script src=`"js/boot-early.min.js?v=$bootEarlyHash`"></script>")
$index = $index.Replace($tagStatus, $statusView)
$lazyManifestJson = ([ordered]@{
  pdfExport         = "js/exam-pdf-export.min.js?v=$examPdfHash"
  cmaModule         = "js/cma-exam-module.min.js?v=$cmaJsHash"
  tuitionInvoice    = "js/tuition-invoice.min.js?v=$tuitionInvHash"
  examAnalyticsJs   = "js/exam-analytics-studio.min.js?v=$easJsHash"
  examAnalyticsCss  = "css/pb_exam_analytics.min.css?v=$easCssHash"
  supabaseExamsJs   = "js/supabase-exams.min.js?v=$sbExamsHash"
  qrCode            = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js"
  qrCodeIntegrity   = "sha384-8FWZA6BGMXhsfO+BLtrJK0We6gg5o1JyO8xQm6peWDEUs17ACA5ziE/NIAkl9z2k"
} | ConvertTo-Json -Compress)
$index = $index.Replace($tagCore, (@(
  '<!-- Core boot scripts (deferred, exact execution order) + strict-CSP JSON lazy asset manifest -->',
  "    <div hidden id=`"pb-lazy-assets-manifest`">$([System.Net.WebUtility]::HtmlEncode($lazyManifestJson))</div>",
  '    <script defer src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js" integrity="sha384-FwcSWLQVADltHPNUvAcFYVAWQOxfo21+ooyn1d4/w2k41CctUzs4Fn9o3nO11RE7" crossorigin="anonymous"></script>',
  "    <script defer src=`"js/pb-utils.min.js?v=$pbUtilsHash`"></script>",
  "    <script defer src=`"js/icons.min.js?v=$iconsJsHash`"></script>",
  "    <script defer src=`"js/pb_notifications.min.js?v=$notifyJsHash`"></script>",
  "    <script defer src=`"js/config.min.js?v=$configHash`"></script>",
  "    <script defer src=`"js/drive-storage.min.js?v=$driveHash`"></script>",
  "    <script defer src=`"js/supabase-backend.min.js?v=$sbBackendHash`"></script>",
  "    <script defer src=`"js/api.min.js?v=$apiHash`"></script>",
  "    <script defer src=`"js/app.min.js?v=$appHash`"></script>"
) -join "`r`n"))
# doGet() added these via HtmlOutput; add them as real tags.
$index = $index.Replace('<meta charset="UTF-8" />', (@(
  '<meta charset="UTF-8" />',
  '    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />',
  '    <link rel="icon" type="image/webp" href="assets/logo.webp" />'
) -join "`r`n"))
if ($index -match '<\?') { throw 'index.html still contains unresolved Apps Script scriptlets.' }
$index = "<!-- GENERATED from Apps Script Index.html by tools/build-from-apps-script.ps1 - do not edit by hand. -->`r`n" + $index
Write-Text (Join-Path $docs 'index.html') $index

$leftover = Select-String -Path (Join-Path $docs 'js\app.js'), (Join-Path $docs 'index.html') -Pattern 'includePartial_|<\?!?='
if ($leftover) { throw "Unresolved template markers remain: $($leftover | Out-String)" }

Write-Host ('Logo  : {0:N0} bytes -> docs/assets/logo.webp' -f $logoBytes.Length)

# Compute combined site build hash across generated assets + index.html and emit version.json
$verSourceFiles = @(
  'css\styles.min.css',
  'css\pb_icons_and_animations.min.css',
  'css\pb_notifications.min.css',
  'css\pb_cma_cbt.min.css',
  'css\pb_exam_analytics.min.css',
  'fonts\THSarabunPSK-Regular.ttf',
  'fonts\THSarabunPSK-Bold.ttf',
  'fonts\THSarabunPSK-Italic.ttf',
  'fonts\THSarabunPSK-BoldItalic.ttf',
  'js\boot-early.min.js',
  'js\pb-utils.min.js',
  'js\icons.min.js',
  'js\pb_notifications.min.js',
  'js\config.min.js',
  'js\drive-storage.min.js',
  'js\supabase-backend.min.js',
  'js\supabase-exams.min.js',
  'js\tuition-invoice.min.js',
  'js\exam-pdf-export.min.js',
  'js\exam-analytics-studio.min.js',
  'js\cma-exam-module.min.js',
  'assets\logo.webp',
  'assets\ppb-emblem-bw.png',
  'assets\krungthai-logo.png',
  'js\api.min.js',
  'js\app.min.js',
  'index.html'
)
$combinedHashes = ($verSourceFiles | ForEach-Object { Get-ShortAssetHash (Join-Path $docs $_) }) -join ':'
$verSha = [System.Security.Cryptography.SHA256]::Create()
$verBytes = $verSha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($combinedHashes))
$siteBuildVersion = ([BitConverter]::ToString($verBytes) -replace '-', '').ToLowerInvariant().Substring(0, 8)
$indexOutPath = Join-Path $docs 'index.html'
$stampedIndexHtml = [System.IO.File]::ReadAllText($indexOutPath, $utf8NoBom) -replace '<meta\s+name="pb-build-version"\s+content="[^"]*"\s*/?>', "<meta name=`"pb-build-version`" content=`"$siteBuildVersion`" />"
[System.IO.File]::WriteAllText($indexOutPath, $stampedIndexHtml, $utf8NoBom)
$versionManifestJson = (@{
  version = $siteBuildVersion
  builtAtUtc = (Get-Date).ToUniversalTime().ToString('o')
} | ConvertTo-Json -Compress)
[System.IO.File]::WriteAllText((Join-Path $docs 'version.json'), $versionManifestJson, $utf8NoBom)
Write-Host ("Build : version $siteBuildVersion -> docs/version.json")
Write-Host 'Done.'
