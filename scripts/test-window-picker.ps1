# Exercise actual Windows routing. Only inject a press over our own test button.
$ErrorActionPreference = 'Stop'
$script = Get-Content -Raw -Encoding UTF8 -LiteralPath 'desktop/src-tauri/src/pick_window.ps1'
$parts = $script.Split(@('$surface = [PickSurface]::new'), [StringSplitOptions]::None)
. ([scriptblock]::Create($parts[0]))
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class FixtureMouse {
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
    public static void Down(IntPtr button) {
        Point pt;
        if (!GetCursorPos(out pt) || WindowFromPoint(pt) != button)
            throw new Exception("Fixture button is not under the cursor");
        mouse_event(2, 0, 0, 0, UIntPtr.Zero);
    }
    public static void Up() { mouse_event(4, 0, 0, 0, UIntPtr.Zero); }
}
'@

function Wait-PickerCondition([scriptblock]$condition, [string]$failure) {
    $wait = [Diagnostics.Stopwatch]::StartNew()
    do {
        [Windows.Forms.Application]::DoEvents()
        if (& $condition) { return }
        Start-Sleep -Milliseconds 10
    } while ($wait.ElapsedMilliseconds -lt 4000)
    throw "$failure ($($surface.Caption))"
}

$sample = [Windows.Forms.Form]::new()
$sample.Text = 'Picker test'
$sample.TopMost = $true
$sample.ShowInTaskbar = $false
$sample.StartPosition = 'CenterScreen'
$sample.ClientSize = [Drawing.Size]::new(480, 300)
$sample.Tag = 0
foreach ($name in 'First','Second') {
    $button = [Windows.Forms.Button]::new()
    $button.Text = $name
    $button.Bounds = [Drawing.Rectangle]::new((20 + 230 * $sample.Controls.Count), 30, 200, 100)
    $button.Add_MouseDown({ $sample.Tag++ })
    $button.Add_MouseUp({ $sample.Tag++ })
    $button.Add_Click({ $sample.Tag++ })
    $sample.Controls.Add($button)
}
$original = [Windows.Forms.Cursor]::Position
try {
    $sample.Show()
    $sample.Refresh()
    $first = $sample.Controls[0].PointToScreen([Drawing.Point]::new(24, 24))
    $second = $sample.Controls[1].PointToScreen([Drawing.Point]::new(24, 24))
    foreach ($drag in $false, $true) {
        $surface = [PickSurface]::new($false)
        $surface.Bounds = $sample.Bounds
        try {
            [Windows.Forms.Cursor]::Position = $first
            # Non-modal so the underlying buttons can actually receive leaked input.
            $surface.Show()
            Wait-PickerCondition { $surface.Caption -like 'First*' -or $surface.Caption -like 'Button First*' } 'No first preview'
            [Windows.Forms.Cursor]::Position = $second
            Wait-PickerCondition { $surface.Caption -like 'Button Second*' -and $surface.Preview.Contains($second) } 'Hover stuck'
            [FixtureMouse]::Down($sample.Controls[1].Handle)
            try {
                if ($drag) {
                    [Windows.Forms.Cursor]::Position = [Drawing.Point]::new(($second.X + 90), ($second.Y + 52))
                    Wait-PickerCondition { $surface.Caption -like '*90 x 52*Release*' } 'Drag preview failed'
                }
            } finally {
                [FixtureMouse]::Up()
            }
            Wait-PickerCondition { !$surface.Visible } 'Selection did not finish'
            if ($sample.Tag -ne 0) { throw 'Selection leaked through to a button' }
            $hit = $surface.Selection
            if (!$hit -or $hit.Window -ne $sample.Handle -or $hit.Point -ne $second) { throw 'Wrong control selected' }
            if ($drag -and ($hit.Crop.Width -ne 90 -or $hit.Crop.Height -ne 52)) { throw 'Wrong crop' }
            if (!$drag -and $hit.Crop.Width -ne 200) { throw 'Wrong button bounds' }
        } finally {
            $surface.Dispose()
        }
    }
    $result = & ([scriptblock]::Create($script.Substring($script.IndexOf('$point = $hit.Point')))) | ConvertFrom-Json
    if ($result.tree[0].name -ne 'Second' -or $result.crop.width -ne 90) { throw 'Wrong selection context' }
    # Positive control: the same click must reach the button once the picker closes.
    $sample.Activate()
    [Windows.Forms.Cursor]::Position = $second
    [FixtureMouse]::Down($sample.Controls[1].Handle)
    [FixtureMouse]::Up()
    Wait-PickerCondition { $sample.Tag -eq 3 } 'Normal clicks did not resume'
} finally {
    $sample.Dispose()
    [Windows.Forms.Cursor]::Position = $original
}

$bounds = [Drawing.Rectangle]::new(-200, -100, 400, 300)
$a = [Drawing.Point]::new(20, 30)
$b = [Drawing.Point]::new(-230, -80)
$crop = [PickSurface]::DragBox($a, $b, $bounds)
if ($crop.X -ne -200 -or $crop.Width -ne 220 -or $crop.Height -ne 110) { throw 'Reverse clipping failed' }
if (![PickSurface]::DragBox($a, [Drawing.Point]::new(22, 31), $bounds).IsEmpty) { throw 'Click jitter became a drag' }
Write-Output 'Verified hover changes, click isolation, drag, clipping, threshold and normal clicks after selection.'
