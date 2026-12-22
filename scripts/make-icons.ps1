# 把 CLI Session Manager 的 App 圖示（build/icon.svg）轉成 electron-builder 與 Electron
# 需要的點陣圖。圖示設計只定義在 icon.svg；本腳本用 GDI+ 重現相同的幾何形狀，
# 因此不需要任何外部影像工具。
#
#   powershell -ExecutionPolicy Bypass -File scripts/make-icons.ps1
#
# 輸出：
#   build/icon.png                    1024x1024，electron-builder 使用（win/mac/linux）
#   build/icon.ico                    16..256 多尺寸，electron-builder 使用（win）
#   src/renderer/public/icon.png      256x256，執行時 BrowserWindow 使用

param(
  [switch]$Preview  # 另外輸出 build/icon-preview.png，列出所有產生的尺寸
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$buildDir = Join-Path $root 'build'
$publicDir = Join-Path $root 'src/renderer/public'
New-Item -ItemType Directory -Force -Path $buildDir, $publicDir | Out-Null

$ink = [System.Drawing.ColorTranslator]::FromHtml('#F2F4F8')
$chevInk = [System.Drawing.ColorTranslator]::FromHtml('#F1F4F9')
$bgTop = [System.Drawing.ColorTranslator]::FromHtml('#2E323A')
$bgMid = [System.Drawing.ColorTranslator]::FromHtml('#232529')
$bgBottom = [System.Drawing.ColorTranslator]::FromHtml('#191B1F')
$barColors = @('#E08A6B', '#6BA0F7', '#34C39E', '#AC97F8') |
  ForEach-Object { [System.Drawing.ColorTranslator]::FromHtml($_) }
$barEnds = @(772, 722, 772, 692)
# 底板邊距與中間圖案的放大倍率（深色工作列上底板不明顯，圖案要夠大才不會顯得小）
$pad = 16
$glyphScale = 1.2

function New-RoundedRectPath([single]$x, [single]$y, [single]$w, [single]$h, [single]$r) {
  $path = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-IconBitmap([int]$size) {
  $s = $size / 1024.0
  $bmp = [System.Drawing.Bitmap]::new($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  # 主體：帶有柔和垂直漸層的圓角方形。
  $bodyRect = [System.Drawing.RectangleF]::new($pad * $s, $pad * $s, (1024 - 2 * $pad) * $s, (1024 - 2 * $pad) * $s)
  $body = New-RoundedRectPath $bodyRect.X $bodyRect.Y $bodyRect.Width $bodyRect.Height (232 * $s)
  $fill = [System.Drawing.Drawing2D.LinearGradientBrush]::new($bodyRect, $bgTop, $bgBottom, [single]90)
  $blend = [System.Drawing.Drawing2D.ColorBlend]::new(3)
  $blend.Colors = @($bgTop, $bgMid, $bgBottom)
  $blend.Positions = @([single]0, [single]0.55, [single]1)
  $fill.InterpolationColors = $blend
  $g.FillPath($fill, $body)

  # 內側邊緣高光。
  $rimRect = [System.Drawing.RectangleF]::new(($pad + 2) * $s, ($pad + 2) * $s, (1020 - 2 * $pad) * $s, (1020 - 2 * $pad) * $s)
  $rim = New-RoundedRectPath $rimRect.X $rimRect.Y $rimRect.Width $rimRect.Height (230 * $s)
  $rimPen = [System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(23, 255, 255, 255), [single](4 * $s))
  $g.DrawPath($rimPen, $rim)

  # 中間圖案以畫布中心放大
  $g.TranslateTransform([single](512 * $s), [single](512 * $s))
  $g.ScaleTransform([single]$glyphScale, [single]$glyphScale)
  $g.TranslateTransform([single](-512 * $s), [single](-512 * $s))

  # 終端機提示符號 chevron。
  $chevPen = [System.Drawing.Pen]::new($chevInk, [single](68 * $s))
  $chevPen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $chevPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $chevPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $chevPath = [System.Drawing.Drawing2D.GraphicsPath]::new()
  $chevPath.AddLine(252 * $s, 352 * $s, 424 * $s, 512 * $s)
  $chevPath.AddLine(424 * $s, 512 * $s, 252 * $s, 672 * $s)
  $g.DrawPath($chevPen, $chevPath)

  # 四條 session 橫條，每個支援的 CLI 一條（Claude / Antigravity / Codex / OpenCode）。
  for ($i = 0; $i -lt 4; $i++) {
    $pen = [System.Drawing.Pen]::new($barColors[$i], [single](56 * $s))
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $y = (368 + 96 * $i) * $s
    $g.DrawLine($pen, [single](532 * $s), [single]$y, [single]($barEnds[$i] * $s), [single]$y)
    $pen.Dispose()
  }

  $g.ResetTransform()
  $chevPath.Dispose(); $chevPen.Dispose()
  $rimPen.Dispose(); $rim.Dispose(); $fill.Dispose(); $body.Dispose()
  $g.Dispose()
  return $bmp
}

# --- PNG 圖檔 -----------------------------------------------------------------
$icon1024 = New-IconBitmap 1024
$icon1024.Save((Join-Path $buildDir 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$icon1024.Dispose()
Write-Host 'wrote build/icon.png (1024x1024)'

$icon256 = New-IconBitmap 256
$icon256.Save((Join-Path $publicDir 'icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
$icon256.Dispose()
Write-Host 'wrote src/renderer/public/icon.png (256x256)'

# --- Windows .ico --------------------------------------------------------------
# 小尺寸存成未壓縮的 32bpp DIB（工具相容性最廣，包含 Win32 載入器），
# 256px 則依格式慣例存成 PNG。
function Get-IconDibBytes([System.Drawing.Bitmap]$bmp) {
  $size = $bmp.Width
  $ms = [System.IO.MemoryStream]::new()
  $bw = [System.IO.BinaryWriter]::new($ms)
  $bw.Write([uint32]40)                        # biSize
  $bw.Write([int32]$size)                      # biWidth
  $bw.Write([int32]($size * 2))                # biHeight（XOR + AND）
  $bw.Write([uint16]1)                         # biPlanes
  $bw.Write([uint16]32)                        # biBitCount
  $bw.Write([uint32]0)                         # biCompression = BI_RGB
  $bw.Write([uint32]($size * $size * 4))       # biSizeImage
  $bw.Write([int32]0); $bw.Write([int32]0)     # 每公尺像素數
  $bw.Write([uint32]0); $bw.Write([uint32]0)   # 使用的色彩數 / 重要色彩數
  for ($y = $size - 1; $y -ge 0; $y--) {
    for ($x = 0; $x -lt $size; $x++) {
      $c = $bmp.GetPixel($x, $y)
      $bw.Write([byte]$c.B); $bw.Write([byte]$c.G); $bw.Write([byte]$c.R); $bw.Write([byte]$c.A)
    }
  }
  $rowBytes = [int]([Math]::Floor(($size + 31) / 32) * 4)
  $bw.Write((New-Object byte[] ($rowBytes * $size)))  # AND 遮罩（以 alpha 為準）
  $bw.Flush()
  $bytes = $ms.ToArray()
  $bw.Dispose(); $ms.Dispose()
  return , $bytes
}

$icoSizes = @(16, 24, 32, 48, 64, 128, 256)
$payloads = foreach ($size in $icoSizes) {
  $bmp = New-IconBitmap $size
  if ($size -ge 256) {
    $ms = [System.IO.MemoryStream]::new()
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bytes = $ms.ToArray()
    $ms.Dispose()
  }
  else {
    $bytes = Get-IconDibBytes $bmp
  }
  $bmp.Dispose()
  , $bytes
}

$icoPath = Join-Path $buildDir 'icon.ico'
$fs = [System.IO.File]::Create($icoPath)
$bw = [System.IO.BinaryWriter]::new($fs)
$bw.Write([uint16]0)                 # 保留欄位
$bw.Write([uint16]1)                 # 類型：icon
$bw.Write([uint16]$icoSizes.Count)   # 圖像數量

$offset = 6 + 16 * $icoSizes.Count
for ($i = 0; $i -lt $icoSizes.Count; $i++) {
  $size = $icoSizes[$i]
  $data = $payloads[$i]
  $bw.Write([byte]($(if ($size -ge 256) { 0 } else { $size })))  # 寬度
  $bw.Write([byte]($(if ($size -ge 256) { 0 } else { $size })))  # 高度
  $bw.Write([byte]0)                 # 調色盤色彩數
  $bw.Write([byte]0)                 # 保留欄位
  $bw.Write([uint16]1)               # 色彩平面數
  $bw.Write([uint16]32)              # 每像素位元數
  $bw.Write([uint32]$data.Length)    # 資料大小
  $bw.Write([uint32]$offset)         # 資料位移
  $offset += $data.Length
}
foreach ($data in $payloads) { $bw.Write($data) }
$bw.Flush(); $bw.Dispose(); $fs.Dispose()
Write-Host "wrote build/icon.ico ($($icoSizes -join ', ') px)"

# --- 選用的預覽總表，方便目視檢查每個尺寸 -----------------------------------
if ($Preview) {
  $sheet = [System.Drawing.Bitmap]::new(1000, 420, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($sheet)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.ColorTranslator]::FromHtml('#232529'))
  $g.FillRectangle([System.Drawing.SolidBrush]::new([System.Drawing.ColorTranslator]::FromHtml('#F0F0F0')), 0, 210, 1000, 210)

  $x = 30
  foreach ($size in @(16, 24, 32, 48, 64, 128, 256)) {
    $bmp = New-IconBitmap $size
    $g.DrawImage($bmp, $x, 105 - [int]($size / 2), $size, $size)
    $g.DrawImage($bmp, $x, 315 - [int]($size / 2), $size, $size)
    $x += $size + 30
    $bmp.Dispose()
  }
  $g.Dispose()
  $sheet.Save((Join-Path $buildDir 'icon-preview.png'), [System.Drawing.Imaging.ImageFormat]::Png)
  $sheet.Dispose()
  Write-Host 'wrote build/icon-preview.png'
}
