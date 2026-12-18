# The overlay must stay transparent to WindowFromPoint and UI Automation.
# Intercept button presses only for the lifetime of this selection.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase
$references = @(
    'System.Drawing', 'System.Windows.Forms',
    [Windows.Automation.AutomationElement].Assembly.Location,
    [Windows.Automation.ControlType].Assembly.Location,
    [Windows.Point].Assembly.Location
) | Select-Object -Unique
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

public class PickSurface : Form {
    delegate IntPtr MouseProc(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, MouseProc proc, IntPtr module, uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    struct RECT { public int Left, Top, Right, Bottom; }

    public class Hit {
        public IntPtr Window;
        public Rectangle Bounds;
        public Point Point;
        public Rectangle Crop;
        public string Label;
    }

    readonly bool full;
    readonly Timer refresh = new Timer { Interval = 16 };
    readonly MouseProc mouseProc;
    IntPtr mouseHook;
    readonly DateTime deadline = DateTime.UtcNow.AddMinutes(1);
    Task<Hit> pending;
    Hit hover, start;
    Point? anchor, release;
    Point cursor;
    Rectangle drag;
    public Hit Selection;
    public Rectangle Preview { get; private set; }
    public string Caption { get; private set; }

    public PickSurface(bool fullWindow) {
        full = fullWindow;
        mouseProc = InterceptButton;
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = SystemInformation.VirtualScreen;
        TopMost = true;
        ShowInTaskbar = false;
        BackColor = TransparencyKey = Color.Magenta;
        Cursor = Cursors.Cross;
        DoubleBuffered = true;
        refresh.Tick += delegate { UpdatePointer(); };
    }

    protected override CreateParams CreateParams {
        get {
            var p = base.CreateParams;
            p.ExStyle |= 0x80000 | 0x20; // WS_EX_LAYERED | WS_EX_TRANSPARENT
            return p;
        }
    }

    protected override void OnShown(EventArgs e) {
        Activate();
        mouseHook = SetWindowsHookEx(14, mouseProc, GetModuleHandle(null), 0); // WH_MOUSE_LL
        if (mouseHook == IntPtr.Zero) {
            Close();
            return;
        }
        cursor = Cursor.Position;
        Cursor.Current = Cursors.Cross;
        ShowPreview(Rectangle.Empty, "Select a control");
        refresh.Start();
        base.OnShown(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e) {
        StopPicking();
        base.OnFormClosed(e);
    }

    protected override void Dispose(bool disposing) {
        if (disposing) StopPicking();
        base.Dispose(disposing);
    }

    void StopPicking() {
        if (mouseHook != IntPtr.Zero) {
            UnhookWindowsHookEx(mouseHook);
            mouseHook = IntPtr.Zero;
        }
        refresh.Dispose();
    }

    // Never run accessibility queries or draw inside the hook. Consume both
    // halves of a click, including the release that dismisses the picker.
    IntPtr InterceptButton(int code, IntPtr message, IntPtr data) {
        int msg = message.ToInt32();
        if (code < 0 || !((msg >= 0x201 && msg <= 0x209) || msg == 0x20B || msg == 0x20C))
            return CallNextHookEx(mouseHook, code, message, data);
        if (msg == 0x201 && !anchor.HasValue) {
            anchor = new Point(Marshal.ReadInt32(data), Marshal.ReadInt32(data, 4));
        } else if (msg == 0x202 && anchor.HasValue && !release.HasValue) {
            release = new Point(Marshal.ReadInt32(data), Marshal.ReadInt32(data, 4));
        } else if (msg == 0x205 || msg == 0x208 || msg == 0x20C) {
            BeginInvoke(new Action(Close));
        }
        return new IntPtr(1);
    }

    protected override void OnKeyDown(KeyEventArgs e) {
        if (e.KeyCode == Keys.Escape) Close();
        base.OnKeyDown(e);
    }

    // UIA providers can be slow. Only one probe runs at once and drag painting
    // never waits on an application to answer an accessibility request.
    public static Hit Probe(Point pt) {
        IntPtr old = SetThreadDpiAwarenessContext(new IntPtr(-4));
        try {
            IntPtr hwnd = GetAncestor(WindowFromPoint(pt), 2);
            RECT r;
            if (hwnd == IntPtr.Zero || !GetWindowRect(hwnd, out r)) return null;
            Rectangle window = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
            var hit = new Hit { Window = hwnd, Point = pt, Bounds = window, Label = "Area" };
            hit.Crop = Rectangle.Intersect(window, new Rectangle(pt.X - 160, pt.Y - 100, 320, 200));
            try {
                var el = AutomationElement.FromPoint(new System.Windows.Point(pt.X, pt.Y));
                var info = el.Current;
                var role = info.ControlType.ProgrammaticName.Replace("ControlType.", "");
                var name = info.IsPassword || role == "Edit" ? "" : info.Name ?? "";
                hit.Label = role + " " + name.Substring(0, Math.Min(name.Length, 50));
                var box = info.BoundingRectangle;
                if (box.Contains(pt.X, pt.Y) && box.Width * box.Height < 0.8 * window.Width * window.Height) {
                    hit.Crop = Rectangle.Intersect(window, Rectangle.FromLTRB(
                        (int)Math.Floor(box.Left), (int)Math.Floor(box.Top),
                        (int)Math.Ceiling(box.Right), (int)Math.Ceiling(box.Bottom)));
                }
            } catch (ElementNotAvailableException) {
            } catch (InvalidOperationException) {
            } catch (COMException) {
            } catch (UnauthorizedAccessException) {}
            return hit;
        } finally {
            SetThreadDpiAwarenessContext(old);
        }
    }

    void UpdatePointer() {
        if (DateTime.UtcNow >= deadline || GetAsyncKeyState((int)Keys.Escape) < 0) {
            Close();
            return;
        }
        // A click-through form need not receive WM_MOUSEMOVE, even when it
        // owns focus. Read the current screen point independently of focus.
        cursor = release ?? Cursor.Position;
        Point target = anchor ?? cursor;
        if (hover != null && !hover.Crop.Contains(target)) {
            hover = null;
            ShowPreview(Rectangle.Empty, "Select a control");
        }
        if (pending != null) {
            if (!pending.IsCompleted) return;
            var hit = pending.Status == TaskStatus.RanToCompletion ? pending.Result : null;
            pending = null;
            if (hit != null && hit.Point == target) {
                hover = hit;
                ShowPreview(full ? hit.Bounds : hit.Crop, hit.Label);
            } else if (hit == null && anchor.HasValue) {
                Close();
                return;
            }
        }
        if (hover == null || hover.Point != target) {
            pending = Task.Run(() => Probe(target));
            return;
        }
        if (!anchor.HasValue) return;
        start = hover;
        Rectangle next = full ? Rectangle.Empty : DragBox(start.Point, cursor, start.Bounds);
        if (drag != next) {
            drag = next;
            ShowPreview(drag.IsEmpty ? start.Crop : drag, drag.IsEmpty ? start.Label : "Area");
        }
        if (release.HasValue) {
            Selection = start;
            if (!drag.IsEmpty) Selection.Crop = drag;
            Close();
        }
    }

    public static Rectangle DragBox(Point a, Point b, Rectangle bounds) {
        int left = Math.Min(a.X, b.X), top = Math.Min(a.Y, b.Y);
        var box = Rectangle.Intersect(bounds, Rectangle.FromLTRB(left, top, Math.Max(a.X, b.X), Math.Max(a.Y, b.Y)));
        return box.Width >= 4 && box.Height >= 4 ? box : Rectangle.Empty;
    }

    void ShowPreview(Rectangle box, string name) {
        Preview = box;
        string size = box.IsEmpty ? "" : "   " + box.Width + " x " + box.Height;
        string hint = full ? "Click for full window" : drag.IsEmpty ? "Click control or drag area" : "Release to crop";
        Caption = name.Trim() + size + "   |   " + hint + "   |   Esc cancels";
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        var box = Rectangle.Intersect(Preview, Bounds);
        if (!box.IsEmpty) {
            box.Offset(-Left, -Top);
            using (var dark = new Pen(Color.FromArgb(8, 47, 73), 4))
            using (var blue = new Pen(Color.FromArgb(56, 189, 248), 2)) {
                g.DrawRectangle(dark, box);
                g.DrawRectangle(blue, box);
            }
        }
        var screen = Screen.FromPoint(cursor).Bounds;
        var size = TextRenderer.MeasureText(Caption, Font);
        int w = Math.Min(screen.Width, size.Width + 18), h = size.Height + 12;
        int x = Math.Max(screen.Left, Math.Min(cursor.X + 16, screen.Right - w));
        int y = cursor.Y + h + 24 < screen.Bottom ? cursor.Y + 20 : cursor.Y - h - 16;
        var badge = new Rectangle(x - Left, y - Top, w, h);
        using (var background = new SolidBrush(Color.FromArgb(8, 47, 73))) g.FillRectangle(background, badge);
        TextRenderer.DrawText(g, Caption, Font, badge, Color.White,
            TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
    }
}
'@
[void][PickSurface]::SetThreadDpiAwarenessContext([IntPtr](-4))
$surface = [PickSurface]::new($env:CE_ADE_PICK_FULL_WINDOW -eq '1')
try {
    [void]$surface.ShowDialog()
    $hit = $surface.Selection
} finally {
    $surface.Dispose()
}
if (!$hit) { return }
$point = $hit.Point
$hwnd = $hit.Window
$crop = @{ x = $hit.Crop.X; y = $hit.Crop.Y; width = $hit.Crop.Width; height = $hit.Crop.Height }
$tree = @()
$rect = $null
try {
    $node = [Windows.Automation.AutomationElement]::FromPoint([Windows.Point]::new($point.X, $point.Y))
    $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
    while ($node -and $tree.Count -lt 10) {
        $info = $node.Current
        if ($info.IsPassword) { throw 'Password field' }
        $role = $info.ControlType.ProgrammaticName.Replace('ControlType.', '')
        $name = if ($role -eq 'Edit') { '' } else { [string]$info.Name }
        $tree += [ordered]@{
            role = $role
            name = $name.Substring(0, [Math]::Min(100, $name.Length))
            id = [string]$info.AutomationId
            className = [string]$info.ClassName
            enabled = $info.IsEnabled
        }
        if ($tree.Count -eq 1) {
            $box = $info.BoundingRectangle
            if (!$box.IsEmpty -and $box.Width -gt 0 -and $box.Height -gt 0) {
                $rect = @{ x = $box.Left; y = $box.Top; width = $box.Width; height = $box.Height }
            }
        }
        if ($info.NativeWindowHandle -eq $hwnd.ToInt64()) { break }
        $node = $walker.GetParent($node)
    }
} catch {
    if ($_.Exception.Message -eq 'Password field') { throw }
    # A custom-drawn window can still be identified by its process and location.
}
@{ hwnd = $hwnd.ToString(); x = $point.X; y = $point.Y; tree = $tree; rect = $rect; crop = $crop } | ConvertTo-Json -Compress -Depth 5
