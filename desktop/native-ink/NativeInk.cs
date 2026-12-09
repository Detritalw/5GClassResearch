// SPDX-License-Identifier: GPL-3.0-or-later
// Windows 原生批注层：透明、置顶、不激活的 WPF 窗口，绘图时接收指针，其余时间点击穿透。
// 与 Electron 父进程通过命名管道上的 JSON 行协议通信；所有笔迹坐标以 0..1 归一化后发送。
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Ink;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

namespace FiveG.NativeInk
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            Options options;
            try
            {
                options = Options.Parse(args);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error.Message);
                return 2;
            }

            var window = new InkOverlayWindow(options);
            var application = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
            application.Run(window);
            return 0;
        }
    }

    internal sealed class Options
    {
        public string Channel = "";
        public double X;
        public double Y;
        public double Width = 900;
        public double Height = 600;
        public int Page = 1;
        public string Color = "#e23b3b";
        public double PenWidth = 5;
        public int ConnectTimeout = 4000;

        public static Options Parse(string[] args)
        {
            var values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (var index = 0; index < args.Length; index++)
            {
                var argument = args[index];
                if (!argument.StartsWith("--", StringComparison.Ordinal)) continue;
                var key = argument.Substring(2);
                var value = index + 1 < args.Length ? args[++index] : "";
                values[key] = value;
            }

            var options = new Options();
            if (!values.TryGetValue("channel", out options.Channel) || string.IsNullOrWhiteSpace(options.Channel))
                throw new InvalidOperationException("缺少 --channel 参数");
            if (values.ContainsKey("x")) options.X = ReadDouble(values["x"], "x");
            if (values.ContainsKey("y")) options.Y = ReadDouble(values["y"], "y");
            if (values.ContainsKey("width")) options.Width = ReadDouble(values["width"], "width");
            if (values.ContainsKey("height")) options.Height = ReadDouble(values["height"], "height");
            if (values.ContainsKey("page")) options.Page = Math.Max(1, ReadInt(values["page"], "page"));
            if (values.ContainsKey("color") && IsHexColor(values["color"])) options.Color = values["color"];
            if (values.ContainsKey("pen-width")) options.PenWidth = Clamp(ReadDouble(values["pen-width"], "pen-width"), 1, 20);
            if (values.ContainsKey("connect-timeout")) options.ConnectTimeout = Math.Max(500, ReadInt(values["connect-timeout"], "connect-timeout"));
            if (options.Width <= 0 || options.Height <= 0) throw new InvalidOperationException("批注区域无效");
            return options;
        }

        private static bool IsHexColor(string value)
        {
            if (string.IsNullOrEmpty(value) || value.Length != 7 || value[0] != '#') return false;
            for (var index = 1; index < value.Length; index++)
                if (!Uri.IsHexDigit(value[index])) return false;
            return true;
        }

        private static double ReadDouble(string value, string name)
        {
            double parsed;
            if (!double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out parsed) || double.IsNaN(parsed) || double.IsInfinity(parsed))
                throw new InvalidOperationException("参数 --" + name + " 无效");
            return parsed;
        }

        private static int ReadInt(string value, string name)
        {
            int parsed;
            if (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed))
                throw new InvalidOperationException("参数 --" + name + " 无效");
            return parsed;
        }

        private static double Clamp(double value, double min, double max)
        {
            return Math.Min(max, Math.Max(min, value));
        }
    }

    internal sealed class InkOverlayWindow : Window
    {
        private const int GwlExStyle = -20;
        private const int WsExTransparent = 0x20;
        private const int WsExToolWindow = 0x80;
        private const int WsExNoActivate = 0x08000000;
        private const uint SwpNoSize = 0x1;
        private const uint SwpNoMove = 0x2;
        private const uint SwpNoActivate = 0x10;
        private const uint SwpFrameChanged = 0x20;
        private static readonly IntPtr HwndTopmost = new IntPtr(-1);

        private readonly Options options;
        private readonly InkCanvas canvas;
        private readonly Dictionary<int, Stroke> strokesById = new Dictionary<int, Stroke>();
        private readonly Dictionary<Stroke, int> idsByStroke = new Dictionary<Stroke, int>();
        private readonly JavaScriptSerializer serializer = new JavaScriptSerializer();
        private NamedPipeClientStream pipe;
        private StreamWriter writer;
        private StreamReader reader;
        private DispatcherTimer heartbeatTimer;
        private DispatcherTimer topmostTimer;
        private int page;
        private int nextId = 1;
        private bool active;
        private bool erasing;
        private bool ready;
        private bool suppress;
        private bool closed;

        public InkOverlayWindow(Options options)
        {
            this.options = options;
            page = options.Page;

            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            Topmost = true;
            ShowInTaskbar = false;
            ShowActivated = false;
            Focusable = false;
            WindowStartupLocation = WindowStartupLocation.Manual;
            Left = options.X;
            Top = options.Y;
            Width = options.Width;
            Height = options.Height;
            SnapsToDevicePixels = true;
            UseLayoutRounding = true;

            canvas = new InkCanvas
            {
                Background = Brushes.Transparent,
                EditingMode = InkCanvasEditingMode.None,
            };
            canvas.DefaultDrawingAttributes.Color = ParseColor(options.Color);
            canvas.DefaultDrawingAttributes.Width = options.PenWidth;
            canvas.DefaultDrawingAttributes.Height = options.PenWidth;
            canvas.DefaultDrawingAttributes.FitToCurve = true;
            canvas.DefaultDrawingAttributes.StylusTip = StylusTip.Ellipse;
            canvas.Strokes.StrokesChanged += OnStrokesChanged;
            Content = canvas;

            SourceInitialized += (sender, args) => ApplyWindowStyles();
            Loaded += OnLoaded;
            Closed += OnClosed;
        }

        private void OnLoaded(object sender, RoutedEventArgs e)
        {
            ApplyWindowStyles();
            heartbeatTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
            heartbeatTimer.Tick += (timer, args) => SendRaw("{\"type\":\"heartbeat\"}");
            topmostTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(1200) };
            topmostTimer.Tick += (timer, args) => ReassertTopmost();
            topmostTimer.Start();
            var ignored = Task.Run(PipeLoopAsync);
        }

        private async Task PipeLoopAsync()
        {
            try
            {
                var name = options.Channel;
                var separator = name.LastIndexOf('\\');
                if (separator >= 0) name = name.Substring(separator + 1);
                pipe = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
                await pipe.ConnectAsync(options.ConnectTimeout);
                writer = new StreamWriter(pipe, new UTF8Encoding(false)) { AutoFlush = true };
                reader = new StreamReader(pipe, new UTF8Encoding(false));
                await Dispatcher.InvokeAsync(() =>
                {
                    if (closed) return;
                    ready = true;
                    SendRaw("{\"type\":\"ready\"}");
                    if (heartbeatTimer != null) heartbeatTimer.Start();
                });
                var line = await reader.ReadLineAsync();
                while (line != null)
                {
                    var command = line;
                    if (command.Length > 0)
                        await Dispatcher.InvokeAsync(() => HandleCommand(command));
                    line = await reader.ReadLineAsync();
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("native-ink pipe: " + error.Message);
                if (!closed)
                    await Dispatcher.InvokeAsync(() => Application.Current.Shutdown(1));
            }
        }

        private void HandleCommand(string line)
        {
            if (closed) return;
            try
            {
                var map = serializer.Deserialize<Dictionary<string, object>>(line);
                if (map == null) return;
                var type = Text(map, "type");
                switch (type)
                {
                    case "active": SetActive(Bool(map, "active")); break;
                    case "page": SetPage(Int(map, "page")); break;
                    case "config": Configure(map); break;
                    case "render": Render(map); break;
                    case "clear": Clear(); break;
                    case "undo": Undo(); break;
                    case "quit": Application.Current.Shutdown(0); break;
                }
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("native-ink command: " + error.Message);
            }
        }

        private void SetActive(bool value)
        {
            active = value;
            canvas.IsHitTestVisible = value;
            canvas.EditingMode = value
                ? (erasing ? InkCanvasEditingMode.EraseByStroke : InkCanvasEditingMode.Ink)
                : InkCanvasEditingMode.None;
            ApplyWindowStyles();
        }

        private void SetPage(int value)
        {
            if (value < 1) return;
            page = value;
            Clear();
        }

        private void Configure(IDictionary<string, object> map)
        {
            if (map.ContainsKey("color")) canvas.DefaultDrawingAttributes.Color = ParseColor(Text(map, "color"));
            if (map.ContainsKey("width"))
            {
                var width = Clamp(Number(map, "width"), 1, 20);
                canvas.DefaultDrawingAttributes.Width = width;
                canvas.DefaultDrawingAttributes.Height = width;
            }
            if (map.ContainsKey("erasing")) erasing = Bool(map, "erasing");
            if (active) canvas.EditingMode = erasing ? InkCanvasEditingMode.EraseByStroke : InkCanvasEditingMode.Ink;
        }

        private void Render(IDictionary<string, object> map)
        {
            var target = Int(map, "page");
            if (target > 0) page = target;
            suppress = true;
            try
            {
                canvas.Strokes.Clear();
                strokesById.Clear();
                idsByStroke.Clear();
                var list = map.ContainsKey("strokes") ? map["strokes"] as IList : null;
                if (list == null) return;
                foreach (var item in list)
                {
                    var strokeMap = item as Dictionary<string, object>;
                    if (strokeMap == null) continue;
                    var id = Int(strokeMap, "id");
                    if (id == 0) continue;
                    var attributes = canvas.DefaultDrawingAttributes.Clone();
                    attributes.Color = ParseColor(Text(strokeMap, "color"));
                    var width = Number(strokeMap, "width");
                    if (width >= 1 && width <= 20)
                    {
                        attributes.Width = width;
                        attributes.Height = width;
                    }
                    var points = new StylusPointCollection();
                    var rawPoints = strokeMap.ContainsKey("points") ? strokeMap["points"] as IList : null;
                    if (rawPoints != null)
                    {
                        foreach (var raw in rawPoints)
                        {
                            var pointMap = raw as Dictionary<string, object>;
                            if (pointMap == null) continue;
                            points.Add(new StylusPoint(Number(pointMap, "x") * canvas.ActualWidth, Number(pointMap, "y") * canvas.ActualHeight));
                        }
                    }
                    if (points.Count == 0) continue;
                    var stroke = new Stroke(points, attributes);
                    canvas.Strokes.Add(stroke);
                    strokesById[id] = stroke;
                    idsByStroke[stroke] = id;
                    if (id > 0 && id >= nextId) nextId = id + 1;
                }
            }
            finally
            {
                suppress = false;
            }
        }

        private void Clear()
        {
            suppress = true;
            try
            {
                canvas.Strokes.Clear();
                strokesById.Clear();
                idsByStroke.Clear();
            }
            finally
            {
                suppress = false;
            }
        }

        private void Undo()
        {
            if (canvas.Strokes.Count == 0) return;
            suppress = true;
            try
            {
                var stroke = canvas.Strokes[canvas.Strokes.Count - 1];
                canvas.Strokes.Remove(stroke);
                RemoveId(stroke);
            }
            finally
            {
                suppress = false;
            }
        }

        private void OnStrokesChanged(object sender, StrokeCollectionChangedEventArgs args)
        {
            if (suppress || closed) return;
            foreach (Stroke stroke in args.Removed)
            {
                var id = TakeId(stroke);
                if (id != 0) SendRaw("{\"type\":\"erase\",\"page\":" + page + ",\"ids\":[" + id + "]}");
            }
            foreach (Stroke stroke in args.Added)
            {
                if (idsByStroke.ContainsKey(stroke)) continue;
                var id = nextId++;
                strokesById[id] = stroke;
                idsByStroke[stroke] = id;
                SendRaw(StrokeJson(id, stroke));
            }
        }

        private void RemoveId(Stroke stroke)
        {
            int id;
            if (!idsByStroke.TryGetValue(stroke, out id)) return;
            idsByStroke.Remove(stroke);
            strokesById.Remove(id);
        }

        private int TakeId(Stroke stroke)
        {
            int id;
            if (!idsByStroke.TryGetValue(stroke, out id)) return 0;
            RemoveId(stroke);
            return id;
        }

        private string StrokeJson(int id, Stroke stroke)
        {
            var attributes = stroke.DrawingAttributes;
            var size = canvas.ActualWidth > 0 && canvas.ActualHeight > 0
                ? new Size(canvas.ActualWidth, canvas.ActualHeight)
                : new Size(Width, Height);
            var builder = new StringBuilder(64 + stroke.StylusPoints.Count * 32);
            builder.Append("{\"type\":\"stroke\",\"page\":").Append(page)
                .Append(",\"id\":").Append(id)
                .Append(",\"color\":\"").Append(ToHex(attributes.Color))
                .Append("\",\"width\":").Append(Format(attributes.Width))
                .Append(",\"size\":{\"width\":").Append(Format(size.Width))
                .Append(",\"height\":").Append(Format(size.Height))
                .Append("},\"points\":[");
            for (var index = 0; index < stroke.StylusPoints.Count; index++)
            {
                if (index > 0) builder.Append(',');
                builder.Append("{\"x\":").Append(Format(stroke.StylusPoints[index].X))
                    .Append(",\"y\":").Append(Format(stroke.StylusPoints[index].Y)).Append('}');
            }
            builder.Append("]}");
            return builder.ToString();
        }

        private void SendRaw(string message)
        {
            if (writer == null) return;
            try
            {
                writer.WriteLine(message);
            }
            catch (Exception error)
            {
                Console.Error.WriteLine("native-ink write: " + error.Message);
            }
        }

        private void ApplyWindowStyles()
        {
            var handle = new WindowInteropHelper(this).Handle;
            if (handle == IntPtr.Zero) return;
            var style = GetStyle(handle);
            style |= (long)WsExToolWindow | (long)WsExNoActivate;
            if (active) style &= ~(long)WsExTransparent;
            else style |= (long)WsExTransparent;
            SetStyle(handle, style);
            SetWindowPos(handle, HwndTopmost, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpNoActivate | SwpFrameChanged);
        }

        private void ReassertTopmost()
        {
            var handle = new WindowInteropHelper(this).Handle;
            if (handle == IntPtr.Zero) return;
            SetWindowPos(handle, HwndTopmost, 0, 0, 0, 0, SwpNoMove | SwpNoSize | SwpNoActivate);
        }

        private static long GetStyle(IntPtr handle)
        {
            return IntPtr.Size == 8
                ? GetWindowLongPtr64(handle, GwlExStyle).ToInt64()
                : GetWindowLong32(handle, GwlExStyle);
        }

        private static void SetStyle(IntPtr handle, long style)
        {
            if (IntPtr.Size == 8) SetWindowLongPtr64(handle, GwlExStyle, new IntPtr(style));
            else SetWindowLong32(handle, GwlExStyle, (int)style);
        }

        private void OnClosed(object sender, EventArgs args)
        {
            closed = true;
            if (heartbeatTimer != null) heartbeatTimer.Stop();
            if (topmostTimer != null) topmostTimer.Stop();
            try { if (writer != null) writer.Flush(); } catch { }
            try { if (pipe != null) pipe.Dispose(); } catch { }
        }

        private string Text(IDictionary<string, object> map, string key)
        {
            object value;
            return map.TryGetValue(key, out value) && value != null ? Convert.ToString(value, CultureInfo.InvariantCulture) : "";
        }

        private bool Bool(IDictionary<string, object> map, string key)
        {
            object value;
            return map.TryGetValue(key, out value) && value is bool && (bool)value;
        }

        private int Int(IDictionary<string, object> map, string key)
        {
            object value;
            if (!map.TryGetValue(key, out value) || value == null) return 0;
            try { return Convert.ToInt32(value, CultureInfo.InvariantCulture); }
            catch { return 0; }
        }

        private double Number(IDictionary<string, object> map, string key)
        {
            object value;
            if (!map.TryGetValue(key, out value) || value == null) return 0;
            try { return Convert.ToDouble(value, CultureInfo.InvariantCulture); }
            catch { return 0; }
        }

        private static Color ParseColor(string value)
        {
            try
            {
                if (!string.IsNullOrEmpty(value) && value[0] == '#')
                    return (Color)ColorConverter.ConvertFromString(value);
            }
            catch { }
            return (Color)ColorConverter.ConvertFromString("#e23b3b");
        }

        private static string ToHex(Color color)
        {
            return "#" + color.R.ToString("x2", CultureInfo.InvariantCulture)
                + color.G.ToString("x2", CultureInfo.InvariantCulture)
                + color.B.ToString("x2", CultureInfo.InvariantCulture);
        }

        private static string Format(double value)
        {
            return value.ToString("0.###", CultureInfo.InvariantCulture);
        }

        private static double Clamp(double value, double min, double max)
        {
            return Math.Min(max, Math.Max(min, value));
        }

        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")]
        private static extern int GetWindowLong32(IntPtr handle, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongW")]
        private static extern int SetWindowLong32(IntPtr handle, int index, int value);

        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
        private static extern IntPtr GetWindowLongPtr64(IntPtr handle, int index);

        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
        private static extern IntPtr SetWindowLongPtr64(IntPtr handle, int index, IntPtr value);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr handle, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
    }
}
