using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using System.Globalization;
using System.Text.Json;
using Windows.Foundation;
using Windows.System;
using Color = Windows.UI.Color;
using Windows.UI.ViewManagement;

namespace Crosstalk;

internal sealed partial class Shell
{
    static string? SymbolFor(string? name) => name switch
    {
        "plus" or "new" => "\uE710", "search" => "\uE721", "archive" => "\uE7B8", "bookmark" => "\uE734",
        "share" => "\uE72D", "edit" => "\uE70F", "settings" => "\uE713", "sliders" => "\uE9E9",
        "pin" => "\uE718", "unpin" => "\uE77A", "back" => "\uE72B", "computer" => "\uE7F4",
        "trash" or "delete" => "\uE74D", "close" => "\uE711", "menu" => "\uE700", "check" => "\uE73E",
        "chat" => "\uE8BD", "copy" => "\uE8C8", "group" => "\uE716", "down" => "\uE70D", "right" => "\uE76C",
        "refresh" => "\uE72C", "home" => "\uE80F", "star" => "\uE734", "error" => "\uEA39",
        "queued" => "\uE823", "waiting" => "\uE7BA", "working" => "\uE895", "screen" => "\uE7F4",
        "list" => "\uE8FD", "terminal" => "\uE756", "up" => "\uE70E", "more" => "\uE712", _ => null
    };

    static FontIcon Glyph(string? name, double size = 16) => new() { Glyph = SymbolFor(name) ?? "\uE712", FontSize = size };

    IconElement IconFor(Icon? icon)
    {
        if (icon?.Path != null && SymbolFor(icon.Name) == null)
        {
            var color = ColorFor("ink")?.Color ?? new UISettings().GetColorValue(UIColorType.Foreground);
            if (root.RequestedTheme != ElementTheme.Default && !new AccessibilitySettings().HighContrast && colors == null)
                color = root.RequestedTheme == ElementTheme.Light ? Colors.Black : Colors.White;
            if (Vector(icon.Path, null, color, true, 18) is { } image) return image;
        }
        return Glyph(icon?.Name);
    }

#if CROSSTALK_FIXTURE
    static double fixtureTextScale = 1;
#endif
    static TextBlock Text(string? text, double size, bool strong = false, double opacity = 1) => new()
    {
        Text = text ?? "",
#if CROSSTALK_FIXTURE
        FontSize = size * fixtureTextScale,
#else
        FontSize = size,
#endif
        Opacity = opacity, TextTrimming = TextTrimming.CharacterEllipsis,
        VerticalAlignment = VerticalAlignment.Center, FontWeight = strong ? FontWeights.SemiBold : FontWeights.Normal
    };

    static SolidColorBrush? Brush(string? hex)
    {
        if (hex is not { Length: 7 } || hex[0] != '#' ||
            !uint.TryParse(hex.AsSpan(1), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture, out var rgb)) return null;
        return new(Color.FromArgb(255, (byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb));
    }

    bool Dark => root.RequestedTheme == ElementTheme.Default ? root.ActualTheme == ElementTheme.Dark :
        root.RequestedTheme == ElementTheme.Dark;

    /// An agent's picture as the web app has it: its mark in its own colour, on a tile with a trace of that colour.
    Border Avatar(Mark? mark, double size = 36)
    {
        var baseColor = Brush(mark?.Color)?.Color ?? Colors.SlateGray;
        bool high = new AccessibilitySettings().HighContrast;
        var ink = high ? new UISettings().GetColorValue(UIColorType.Foreground) : Brush(mark?.Tile?.Ink)?.Color ?? baseColor;
        var icon = (IconElement?)Vector(mark?.Path, mark?.Box, ink, false, size * .56) ?? Glyph(mark?.Name == "group" ? "group" : "chat", size * .5);
        icon.Foreground = new SolidColorBrush(ink);
        var tile = new Border
        {
            Width = size, Height = size, CornerRadius = new CornerRadius(size * .28),
            BorderBrush = high ? new SolidColorBrush(ink) : Brush(mark?.Tile?.Edge) ?? new(baseColor) { Opacity = .56 },
            Background = high ? null : Brush(mark?.Tile?.Fill) ?? new(baseColor) { Opacity = Dark ? .18 : .12 },
            BorderThickness = new Thickness(1), Child = icon, VerticalAlignment = VerticalAlignment.Center
        };
        if (!string.IsNullOrEmpty(mark?.Label)) AutomationProperties.SetName(tile, mark.Label);
        return tile;
    }

    /// A chat's picture. A group chat shows its first two agents, one over the other.
    FrameworkElement Picture(Mark?[] marks)
    {
        if (marks.Length < 2) return Avatar(marks.FirstOrDefault());
        var both = new Grid { Width = 36, Height = 36, VerticalAlignment = VerticalAlignment.Center };
        var behind = Avatar(marks[1], 25);
        behind.HorizontalAlignment = HorizontalAlignment.Right;
        behind.VerticalAlignment = VerticalAlignment.Top;
        both.Children.Add(behind);
        // A thin gap in the pane's colour keeps the two apart.
        both.Children.Add(new Border
        {
            Width = 29, Height = 29, CornerRadius = new CornerRadius(9), Margin = new Thickness(-2, 0, 0, -2),
            HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Bottom,
            Background = ColorFor("panel", Dark ? "#202020" : "#F3F3F3"), Child = Avatar(marks[0], 25)
        });
        return both;
    }

    /// A state in words has the state's colour: orange for what waits for the person, red for what failed.
    SolidColorBrush? StateInk(string? state) => new AccessibilitySettings().HighContrast ? null : state switch
    {
        "waiting" => ColorFor("warn", Dark ? "#FFB45C" : "#9A4A00"),
        "error" => ColorFor("danger", Dark ? "#FF99A4" : "#C42B1C"),
        _ => null
    };

    /// The state's colour beside its words: a dot, or a ring for an agent that's working (it turns) or waits for a limit.
    FrameworkElement? StateMark(string? state)
    {
        var ink = StateInk(state) ?? new SolidColorBrush(Dark ? Colors.White : Colors.Black) { Opacity = .6 };
        FrameworkElement? mark = state switch
        {
            "working" => new ProgressRing { IsActive = true, Width = 12, Height = 12, MinWidth = 12, MinHeight = 12 },
            "queued" => new Microsoft.UI.Xaml.Shapes.Ellipse { Width = 9, Height = 9, StrokeThickness = 1.5, Stroke = ink },
            "waiting" or "error" => new Microsoft.UI.Xaml.Shapes.Ellipse { Width = 8, Height = 8, Fill = ink },
            _ => null
        };
        if (mark is ProgressRing && ColorFor("accent") is { } accent) ((ProgressRing)mark).Foreground = accent;
        // The words beside it say the same.
        if (mark != null) AutomationProperties.SetAccessibilityView(mark, Microsoft.UI.Xaml.Automation.Peers.AccessibilityView.Raw);
        return mark;
    }

    static void Label(FrameworkElement element, string label, string? hint = null)
    {
        AutomationProperties.SetName(element, label);
        ToolTipService.SetToolTip(element, hint ?? label);
    }

    Button ButtonFor(Item item, bool iconOnly = false)
    {
        var content = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 7 };
        if (item.Icon != null) content.Children.Add(IconFor(item.Icon));
        if (!iconOnly || item.Icon == null) content.Children.Add(Text(item.Label, 14));
        if (item.Count > 0) content.Children.Add(new InfoBadge { Value = item.Count.Value });
        var button = new Button { Content = content, IsEnabled = item.Off != true };
        Label(button, item.Label, item.Hint);
        if (item.Role == "main")
        {
            button.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
            if (ColorFor("accent") is { } background) button.Background = background;
            if (ColorFor("onAccent") is { } foreground) button.Foreground = foreground;
        }
        if (item.Items is { Length: > 0 }) button.Flyout = Flyout(item.Items, action => Act(action));
        else button.Click += (_, _) => Act(item.Act);
        return button;
    }

    MenuFlyoutItemBase Entry(Item item, Action<string> choose)
    {
        if (item.Items is { Length: > 0 })
        {
            var sub = new MenuFlyoutSubItem { Text = item.Label, IsEnabled = item.Off != true };
            if (item.Icon != null) sub.Icon = IconFor(item.Icon);
            foreach (var child in item.Items) sub.Items.Add(Entry(child, choose));
            return sub;
        }
        var entry = new MenuFlyoutItem { Text = item.Label, IsEnabled = item.Off != true };
        if (item.Icon != null || item.On == true) entry.Icon = item.On == true ? Glyph("check") : IconFor(item.Icon);
        if (item.Role == "danger" && !new AccessibilitySettings().HighContrast)
            entry.Foreground = ColorFor("danger", "#CE483F");
        if (item.Key != null) entry.KeyboardAcceleratorTextOverride = item.Key.Replace("mod+", "Ctrl+")
            .Replace("shift+", "Shift+").Replace("alt+", "Alt+");
        entry.Click += (_, _) => choose(item.Act);
        return entry;
    }

    MenuFlyout Flyout(Item[] choices, Action<string> choose)
    {
        var flyout = new MenuFlyout();
        foreach (var item in choices) flyout.Items.Add(Entry(item, choose));
        return flyout;
    }

    bool SearchResult(bool open)
    {
        if (webOnly || chrome?.Screen.Modal == true || chats == null || chats.Search?.Value != search.Text) return false;
        var row = chats.Sections.Where(s => !s.Folded).SelectMany(s => s.Rows).FirstOrDefault();
        if (row == null || !rowControls.TryGetValue(row.Id, out var entry)) return false;
        if (open) InvokeRow(row.Act);
        else
        {
            SetPaneOpen(true);
            DispatcherQueue.TryEnqueue(() => entry.Card.Focus(FocusState.Keyboard));
        }
        return true;
    }

    bool HasFocus(DependencyObject element)
    {
        if (root.XamlRoot == null) return false;
        for (var node = FocusManager.GetFocusedElement(root.XamlRoot) as DependencyObject;
             node != null; node = VisualTreeHelper.GetParent(node))
            if (node == element) return true;
        return false;
    }

    void ConfigureSearch()
    {
        var query = chrome?.Search ?? chats?.Search;
        search.Visibility = !webOnly && query != null ? Visibility.Visible : Visibility.Collapsed;
        if (query == null) return;
        search.PlaceholderText = query.Label;
        AutomationProperties.SetName(search, query.Label);
        if (HasFocus(search) || search.Text == query.Value) return;
        updatingSearch = true;
        search.Text = query.Value ?? "";
        updatingSearch = false;
    }

    // The WinUI header template binds its TextBlock.Text to Content. Passing
    // another TextBlock as Content leaves a blank gap with no accessible text.
    static TextBlock? SectionText(DependencyObject parent)
    {
        if (parent is TextBlock text) return text;
        for (var i = 0; i < VisualTreeHelper.GetChildrenCount(parent); i++)
            if (SectionText(VisualTreeHelper.GetChild(parent, i)) is { } child) return child;
        return null;
    }

    readonly Dictionary<string, (string Data, NavigationViewItem Card, Mark? Mark)> rowControls = new();
    readonly Dictionary<string, (string Data, object Header)> sectionControls = new();
    readonly Dictionary<Shortcut, string> commandKeys = new();
    string? toolbarData, footerData, headerData, commandData, tabData;
    string? lookData;

    void RetireCommands()
    {
        root.KeyboardAccelerators.Clear();
        commandKeys.Clear();
        commandData = null;
        SendKeys();
    }

    void SendKeys() => Send(new
    {
        t = "windows.keys",
        items = commandKeys.Select(pair => new { pair.Key.Key, pair.Key.Shift, pair.Key.Control, pair.Key.Alt,
            rev = chrome?.Rev, act = pair.Value }).ToArray()
    });

    void ResetControls()
    {
        RetireCommands();
        rowControls.Clear();
        sectionControls.Clear();
        toolbarData = footerData = headerData = tabData = lookData = null;
    }

    static void Reconcile(IList<object> existing, List<object> wanted)
    {
        var keep = wanted.ToHashSet();
        for (int i = existing.Count - 1; i >= 0; i--)
            if (!keep.Contains(existing[i])) existing.RemoveAt(i);
        for (int i = 0; i < wanted.Count; i++)
        {
            if (i < existing.Count && existing[i] == wanted[i]) continue;
            int old = existing.IndexOf(wanted[i]);
            if (old >= 0) existing.RemoveAt(old);
            existing.Insert(i, wanted[i]);
        }
    }

    /// A section's name and how many chats it holds. Needs you is the one in colour: the same orange its chats' words have.
    object Heading(Section section, SolidColorBrush? ink)
    {
        if (section.Id == "needs") ink = StateInk("waiting") ?? ink;
        if (string.IsNullOrEmpty(section.Act))
        {
            // Every section's name starts where its chats' tiles do. Windows sets this kind a little further left.
            var heading = new NavigationViewItemHeader { Content = $"{section.Title}  {section.Size}", Margin = new Thickness(7, 0, 0, 0) };
            AutomationProperties.SetName(heading, section.Spoken);
            if (ink != null) heading.Foreground = ink;
            heading.Loaded += (sender, _) =>
            {
                if (sender is not NavigationViewItemHeader current || SectionText(current) is not { } text) return;
                AutomationProperties.SetHeadingLevel(text, Microsoft.UI.Xaml.Automation.Peers.AutomationHeadingLevel.Level2);
                AutomationProperties.SetName(text, section.Spoken);
                text.FontWeight = FontWeights.SemiBold;
                if (ink != null) text.Foreground = ink;
#if CROSSTALK_FIXTURE
                text.FontSize = 13 * fixtureTextScale;
#endif
            };
            return heading;
        }
        var line = new Grid { Width = 284, ColumnSpacing = 6 };
        int start = 0;
        if (section.Id == "pinned")
        {
            line.ColumnDefinitions.Add(AutoColumn());
            Place(line, Glyph("pin", 12), column: start++);
        }
        foreach (var column in new[] { AutoColumn(), StretchColumn(), AutoColumn() }) line.ColumnDefinitions.Add(column);
        var label = Text(section.Title, 13, true);
        var count = Text(section.Size.ToString(), 13, false, .72);
        if (ink != null) label.Foreground = count.Foreground = ink;
        Place(line, label, column: start);
        Place(line, count, column: start + 1);
        Place(line, Glyph(section.Folded ? "right" : "down", 11), column: start + 2);
        var item = new NavigationViewItem { Content = line, SelectsOnInvoked = false, Tag = section.Act };
        Label(item, section.Spoken + (section.Folded ? ", collapsed" : ", expanded"));
        return item;
    }

    void ApplyList(Chats data)
    {
        bool first = chats is null;
        chats = data;
        if (first) ShowShell(!webOnly);
        ConfigureSearch();
        var toolbarKey = JsonSerializer.Serialize(new { data.Machines, data.New });
        if (toolbarData != toolbarKey)
        {
            toolbarData = toolbarKey;
            var toolbar = new Grid { ColumnSpacing = 8, Margin = new Thickness(14, 6, 8, 8), MaxWidth = PaneWidth - 22 };
            toolbar.ColumnDefinitions.Add(StretchColumn());
            toolbar.ColumnDefinitions.Add(AutoColumn());
            if (data.Machines.Length > 0)
            {
                string name = data.Machines.FirstOrDefault(m => m.On == true)?.Label ?? data.Machines[0].Label;
                var caption = new Grid { ColumnSpacing = 7 };
                caption.ColumnDefinitions.Add(AutoColumn());
                caption.ColumnDefinitions.Add(StretchColumn());
                Place(caption, Glyph("computer"));
                Place(caption, Text(name, 14), column: 1);
                Label(caption, name);
                if (data.Machines.Length == 1) Place(toolbar, caption);
                else
                {
                    var choose = new Button { Content = caption, HorizontalContentAlignment = HorizontalAlignment.Stretch,
                        Flyout = Flyout(data.Machines, act => Act(act)) };
                    Label(choose, name);
                    Place(toolbar, choose);
                }
            }
            if (data.New.Length > 0) Place(toolbar, ButtonFor(data.New.Length == 1 ? data.New[0] :
                new Item("new", "New chat", new("plus", null), Role: "main", Items: data.New)), column: 1);
            sidebar.PaneHeader = toolbar;
        }
        NavigationViewItem? selected = null;
#if CROSSTALK_FIXTURE
        bool largeText = fixtureTextScale >= 1.5 || new UISettings().TextScaleFactor >= 1.5;
#else
        bool largeText = new UISettings().TextScaleFactor >= 1.5;
#endif
        var sectionInk = SectionInk();
        var wanted = new List<object>();
        var rows = new HashSet<string>();
        var sections = new HashSet<string>();
        var focused = rowControls.Values.FirstOrDefault(entry => HasFocus(entry.Card)).Card;
        foreach (var section in data.Sections)
        {
            if (!sections.Add(section.Id)) continue;
            string key = JsonSerializer.Serialize(new { section.Title, section.Act, section.Folded, section.Size });
            if (!sectionControls.TryGetValue(section.Id, out var heading) || key != heading.Data)
                sectionControls[section.Id] = heading = (key, Heading(section, sectionInk));
            wanted.Add(heading.Header);
            if (section.Folded) continue;
            foreach (var row in section.Rows)
            {
                if (!rows.Add(row.Id)) continue;
                string stamp = JsonSerializer.Serialize(row);
                var mark = data.Resolve(row.Mark ?? row.Marks?.FirstOrDefault());
                if (!rowControls.TryGetValue(row.Id, out var entry))
                    rowControls[row.Id] = entry = (stamp, ChatRow(row, largeText), mark);
                else if (entry.Data != stamp || entry.Mark != mark)
                {
                    // Keep the actual focus target and pointer capture across text or status changes.
                    ChatRow(row, largeText, entry.Card);
                    rowControls[row.Id] = entry = (stamp, entry.Card, mark);
                }
                wanted.Add(entry.Card);
                if (row.Selected) selected = entry.Card;
            }
        }
        foreach (string id in sectionControls.Keys.Where(k => !sections.Contains(k)).ToArray()) sectionControls.Remove(id);
        foreach (string id in rowControls.Keys.Where(k => !rows.Contains(k)).ToArray()) rowControls.Remove(id);
        if (wanted.Count == 0 && data.Empty != null) wanted.Add(new NavigationViewItemHeader { Content = data.Empty });
        Reconcile(sidebar.MenuItems, wanted);
        // As on the web: the chats themselves are right above.
        var others = data.Foot.Where(item => item.Act != "view.rooms").ToArray();
        var footerKey = JsonSerializer.Serialize(others);
        if (footerData != footerKey)
        {
            footerData = footerKey;
            sidebar.FooterMenuItems.Clear();
            foreach (var action in others)
            {
                var foot = new NavigationViewItem
                {
                    Content = action.Label, Icon = IconFor(action.Icon), Tag = action.Act,
                    SelectsOnInvoked = true, IsEnabled = action.Off != true
                };
                if (action.Items is { Length: > 0 })
                {
                    foot.Tag = null;
                    foreach (var item in action.Items) foot.MenuItems.Add(new NavigationViewItem
                        { Content = item.Label, Icon = IconFor(item.Icon), Tag = item.Act, IsEnabled = item.Off != true });
                }
                sidebar.FooterMenuItems.Add(foot);
            }
        }
        for (int i = 0; i < others.Length; i++)
            if (others[i].On == true) selected = (NavigationViewItem)sidebar.FooterMenuItems[i];
        if (!ReferenceEquals(sidebar.SelectedItem, selected)) sidebar.SelectedItem = selected;
        if (focused != null && wanted.Contains(focused) && !HasFocus(focused)) focused.Focus(FocusState.Keyboard);
        if (chrome?.Screen.Modal == true) Enable(false);
    }

    NavigationViewItem ChatRow(Row row, bool largeText, NavigationViewItem? reused = null)
    {
        var grid = new Grid { Width = 284, ColumnSpacing = 10, MinHeight = 53, Margin = new Thickness(0, 4, 0, 4) };
        grid.ColumnDefinitions.Add(AutoColumn());
        grid.ColumnDefinitions.Add(StretchColumn());
        grid.ColumnDefinitions.Add(AutoColumn());
        var marks = (row.Mark != null ? [row.Mark] : row.Marks ?? []).Select(chats!.Resolve).ToArray();
        var mark = marks.FirstOrDefault();
        Place(grid, Picture(marks));
        var words = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        var name = Text(row.Title, 14, row.Unread);
        words.Children.Add(name);
        if (!string.IsNullOrWhiteSpace(row.Line))
        {
            var ink = StateInk(row.State);
            var line = Text(row.Line, 12, false, ink == null ? .71 : 1);
            if (ink != null) line.Foreground = ink;
            if (largeText) { line.TextWrapping = TextWrapping.Wrap; line.MaxLines = 2; }
            var second = new Grid { ColumnSpacing = 6 };
            second.ColumnDefinitions.Add(AutoColumn());
            second.ColumnDefinitions.Add(StretchColumn());
            if (StateMark(row.State) is { } state) Place(second, state);
            else second.ColumnSpacing = 0;
            Place(second, line, column: 1);
            words.Children.Add(second);
        }
        if (largeText) { name.TextWrapping = TextWrapping.Wrap; name.MaxLines = 2; }
        Place(grid, words, column: 1);
        if (row.Unread)
        {
            var unread = new InfoBadge { Value = -1, MinWidth = 9, MinHeight = 9, VerticalAlignment = VerticalAlignment.Center };
            if (ColorFor("accent") is { } accent) unread.Background = accent;
            AutomationProperties.SetName(unread, "Unread");
            Place(grid, unread, column: 2);
        }
        var card = reused ?? new NavigationViewItem { MinHeight = 60 };
        if (reused == null && !new AccessibilitySettings().HighContrast)
        {
            // The open chat, tinted in its agent's colour.
            var tint = Brush(mark?.Color)?.Color ?? Colors.SlateGray;
            Color At(byte alpha) => Color.FromArgb(alpha, tint.R, tint.G, tint.B);
            LinearGradientBrush Tint(byte strong, byte faint) => new(new GradientStopCollection
                { new() { Color = At(strong), Offset = 0 }, new() { Color = At(faint), Offset = 1 } }, 0);
            card.Resources["NavigationViewItemBackgroundSelected"] = Tint(72, 28);
            card.Resources["NavigationViewItemBackgroundSelectedPointerOver"] = Tint(88, 40);
            card.Resources["NavigationViewItemBackgroundSelectedPressed"] = Tint(60, 24);
        }
        if (isDesktop)
        {
            grid.Background = new SolidColorBrush(Colors.Transparent);
            ConfigureDrop(grid);
            if (reused == null) ConfigureDrop(card);
        }
        card.Content = grid;
        card.Tag = row.Act;
        AutomationProperties.SetAutomationId(card, row.Selected ? "SelectedChatRow" : "ChatRow");
        if (card.ContextFlyout?.IsOpen != true)
            InstallRowMenu(card, row);
        Label(card, row.AccessibleName(mark?.Label));
        return card;
    }

    void InstallRowMenu(NavigationViewItem card, Row row)
    {
        if (row.Menu.Length == 0) { card.ContextFlyout = null; return; }
        string id = row.Id;
        var menu = Flyout(row.Menu, act => Act(act));
        menu.Closed += (_, _) =>
        {
            if (!rowControls.TryGetValue(id, out var entry) || entry.Card != card || card.ContextFlyout != menu) return;
            // The page may have replaced the menu's choices while it was
            // open. Read the last revision on close instead of a captured row.
            var latest = chats?.Sections.SelectMany(s => s.Rows).FirstOrDefault(r => r.Id == id);
            if (latest != null && !ReferenceEquals(latest, row)) InstallRowMenu(card, latest);
        };
        card.ContextFlyout = menu;
    }

    void ApplyChrome(Chrome data)
    {
        bool first = chrome == null;
        chrome = data;
        if (first) ShowShell(!webOnly);
        Enable(!data.Screen.Modal);
        title.IsBackButtonVisible = !webOnly && data.Back != null;
        if (data.Screen.Modal || webOnly) { RetireCommands(); return; }
        ConfigureSearch();
        var headerKey = JsonSerializer.Serialize(new { data.Screen, data.Leading, data.Trailing, data.More });
        if (headerKey != headerData)
        {
            headerData = headerKey;
            RenderHeader(data);
        }
        var commandKey = JsonSerializer.Serialize(new { data.Commands, data.Screen.Id });
        if (commandData != commandKey)
        {
            commandData = commandKey;
            RenderCommands(data);
        }
        SendKeys();
        var items = data.Segments.Concat(data.Tabs.Where(tab => chats?.Foot.Any(f => f.Act == tab.Act) != true)).ToArray();
        var tabsKey = JsonSerializer.Serialize(items);
        if (tabData != tabsKey)
        {
            tabData = tabsKey;
            tabs.Children.Clear();
            foreach (var item in items) tabs.Children.Add(ButtonFor(item.On == true ? item with { Role = "main" } : item));
        }
        tabs.Visibility = !webOnly && tabs.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    void RenderHeader(Chrome data)
    {
        header.Children.Clear();
        var left = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8, Margin = new Thickness(0, 0, 10, 0) };
        foreach (var item in data.Leading) left.Children.Add(ButtonFor(item, true));
        if (data.Screen.Mark != null) left.Children.Add(Avatar(data.Screen.Mark));
        Place(header, left);
        var lines = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        lines.Children.Add(Text(data.Screen.Title, 18, true));
        if (!string.IsNullOrEmpty(data.Screen.Subtitle)) lines.Children.Add(Text(data.Screen.Subtitle, 12, false, .72));
        if (!string.IsNullOrEmpty(data.Screen.TitleAct))
        {
            var rename = new Button
            {
                Content = lines, Background = null, BorderThickness = new Thickness(0),
                Padding = new Thickness(4), HorizontalContentAlignment = HorizontalAlignment.Left
            };
            Label(rename, data.Screen.Title);
            if (data.Screen.Id == "room") AutomationProperties.SetAutomationId(rename, "CurrentChatTitle");
            rename.Click += (_, _) => Act(data.Screen.TitleAct);
            Place(header, rename, column: 1);
        }
        else
        {
            if (data.Screen.Id == "room") AutomationProperties.SetAutomationId((TextBlock)lines.Children[0], "CurrentChatTitle");
            Place(header, lines, column: 1);
        }
        var commands = new CommandBar { DefaultLabelPosition = CommandBarDefaultLabelPosition.Collapsed, Background = null };
        AutomationProperties.SetName(commands, "Actions");
        foreach (var item in data.Trailing.Concat(data.More))
        {
            var action = new AppBarButton { Label = item.Label, Icon = IconFor(item.Icon), IsEnabled = item.Off != true };
            Label(action, item.Label, item.Hint);
            if (item.Items is { Length: > 0 }) action.Flyout = Flyout(item.Items, act => Act(act));
            else action.Click += (_, _) => Act(item.Act);
            if (data.Trailing.Contains(item)) commands.PrimaryCommands.Add(action);
            else commands.SecondaryCommands.Add(action);
        }
        if (data.Trailing.Length + data.More.Length > 0) Place(header, commands, column: 2);
    }

    void RenderCommands(Chrome data)
    {
        root.KeyboardAccelerators.Clear();
        commandKeys.Clear();
        var menu = new MenuFlyout();
        var keys = new HashSet<Shortcut>();
        foreach (var group in data.Commands)
        {
            var sub = new MenuFlyoutSubItem { Text = group.Label };
            foreach (var action in group.Items)
            {
                sub.Items.Add(Entry(action, id => Act(id)));
                if (data.Screen.Id == "terminal" || action.Off == true || Shortcut.Parse(action.Key) is not { } key || !keys.Add(key)) continue;
                commandKeys[key] = action.Act;
                var modifiers = VirtualKeyModifiers.None;
                if (key.Control) modifiers |= VirtualKeyModifiers.Control;
                if (key.Shift) modifiers |= VirtualKeyModifiers.Shift;
                if (key.Alt) modifiers |= VirtualKeyModifiers.Menu;
                var shortcut = new KeyboardAccelerator { Key = (VirtualKey)key.Key, Modifiers = modifiers };
                shortcut.Invoked += (_, args) =>
                {
                    if (webOnly || !ready || chrome?.Screen.Modal != false || (browser != null && HasFocus(browser)) ||
                        commandKeys.GetValueOrDefault(key) != action.Act) return;
                    Act(action.Act);
                    args.Handled = true;
                };
                root.KeyboardAccelerators.Add(shortcut);
            }
            menu.Items.Add(sub);
        }
        if (isDesktop)
        {
            var refresh = new MenuFlyoutItem { Text = "Refresh chats" };
            refresh.Click += (_, _) => Act("chats.refresh");
            menu.Items.Add(refresh);
            var copies = new MenuFlyoutItem { Text = "Unsent replies and drafts" };
            copies.Click += async (_, _) => await ReviewFailedReplies();
            menu.Items.Add(copies);
            var quit = new MenuFlyoutItem { Text = "Quit" };
            quit.Click += (_, _) => Desktop.Leave();
            menu.Items.Add(quit);
        }
        var button = new Button { Content = Glyph("more"), Flyout = menu, Background = null, BorderThickness = new Thickness(0) };
        Label(button, "Commands");
        title.RightHeader = webOnly || menu.Items.Count == 0 ? null : button;
    }

    SolidColorBrush? SectionInk()
    {
        if (ColorFor("panel") is not { } panel) return null;
        // The same contrast target as the page, even in a hand-picked palette.
        static double Light(Color c)
        {
            static double Channel(double x) => x <= .04045 ? x / 12.92 : Math.Pow((x + .055) / 1.055, 2.4);
            return .05 + .2126 * Channel(c.R / 255d) + .7152 * Channel(c.G / 255d) + .0722 * Channel(c.B / 255d);
        }
        double bg = Light(panel.Color);
        foreach (var name in new[] { "ink2", "ink" })
        {
            if (ColorFor(name) is not { } ink) continue;
            double fg = Light(ink.Color);
            if (Math.Max(bg, fg) >= 4.5 * Math.Min(bg, fg)) return ink;
        }
        return new SolidColorBrush(bg >= .225 ? Colors.Black : Colors.White);
    }

    // CSS supplies the 30% black scrim inside the web surface. One matching
    // layer fills its complement, without putting controls into Disabled state.
    readonly Microsoft.UI.Xaml.Shapes.Path smoke = new()
    {
        Fill = new SolidColorBrush(Color.FromArgb(77, 0, 0, 0)),
        Visibility = Visibility.Collapsed, Stretch = Stretch.None
    };
    Rect cutout, outer;

    void Back()
    {
        // The current page supplies its own Close action. Never re-enable
        // arbitrary toolbar commands or send a stale close after dismissal.
        if (chrome?.Back is not { Act.Length: > 0 } back || back.Off == true) return;
        if (chrome.Screen.Modal) Send(new { t = "act", act = back.Act });
        else Act(back.Act);
    }

    void SetupModalLayer()
    {
        Place(root, smoke);
        smoke.Tapped += (_, args) =>
        {
            args.Handled = true;
            if (chrome?.Screen.Modal == true) Back();
        };
        Grid.SetRowSpan(smoke, 2);
        browserSlot.LayoutUpdated += (_, _) => { if (smoke.Visibility == Visibility.Visible) PositionSmoke(); };
        root.GettingFocus += (_, args) =>
        {
            if (smoke.Visibility != Visibility.Visible || browser == null) return;
            for (var target = args.NewFocusedElement; target != null; target = VisualTreeHelper.GetParent(target))
                if (target == browserSlot) return;
            if (!args.TrySetNewFocusedElement(browser)) args.TryCancel();
        };
    }

    void PositionSmoke()
    {
        var frame = new Rect(0, 0, root.ActualWidth, root.ActualHeight);
        var hole = browserSlot.TransformToVisual(root).TransformBounds(new Rect(0, 0, browserSlot.ActualWidth, browserSlot.ActualHeight));
        if (frame == outer && hole == cutout) return;
        outer = frame;
        cutout = hole;
        var geometry = new GeometryGroup { FillRule = FillRule.EvenOdd };
        geometry.Children.Add(new RectangleGeometry { Rect = frame });
        geometry.Children.Add(new RectangleGeometry { Rect = hole });
        smoke.Data = geometry;
    }

    void Enable(bool enabled)
    {
        if (enabled) { smoke.Visibility = Visibility.Collapsed; return; }
        if (compact && PaneOpen) SetPaneOpen(false);
        if (smoke.Visibility == Visibility.Visible) return;
        smoke.Visibility = Visibility.Visible;
        PositionSmoke();
        browser?.Focus(FocusState.Programmatic);
    }

    Dictionary<string, string>? colors;
    SolidColorBrush? ColorFor(string name, string? fallback = null) => Brush(colors?.GetValueOrDefault(name) ?? fallback);

    void ResetColors()
    {
        colors = null;
        root.ClearValue(Panel.BackgroundProperty);
        body.ClearValue(Panel.BackgroundProperty);
        sidebar.ClearValue(Control.BackgroundProperty);
        sidebar.ClearValue(Control.ForegroundProperty);
    }

    void ApplyLook(Look appearance)
    {
        if (appearance.Mode is not ("web" or "theme" or "platform")) return;
        var signature = JsonSerializer.Serialize(new { appearance, large = new UISettings().TextScaleFactor >= 1.5 });
        if (lookData != signature)
        {
            ResetControls();
            lookData = signature;
        }
        webOnly = appearance.Mode == "web";
        ResetColors();
        root.RequestedTheme = appearance.Mode == "platform" ? platformTheme :
            appearance.Scheme == "dark" ? ElementTheme.Dark : ElementTheme.Light;
        if (capture || SystemBackdrop == null)
            root.Background = Brush(appearance.Scheme == "dark" ? "#202020" : "#F3F3F3");
        if (browser != null && capture)
            browser.DefaultBackgroundColor = (Brush(appearance.Colors?.GetValueOrDefault("page")) ??
                Brush(appearance.Scheme == "dark" ? "#202020" : "#F3F3F3"))!.Color;
        if (appearance.Mode == "theme" && !new AccessibilitySettings().HighContrast)
        {
            colors = appearance.Colors;
            if (ColorFor("panel") is { } panel) root.Background = sidebar.Background = panel;
            if (ColorFor("page") is { } page) body.Background = page;
            if (ColorFor("ink") is { } ink) sidebar.Foreground = ink;
        }
        ShowShell(!webOnly && (chrome != null || chats != null));
        PaneColors();
        if (chats != null && !webOnly) ApplyList(chats);
        if (chrome != null) ApplyChrome(chrome);
    }

    void ShowMenu(Menu data)
    {
        var host = browser;
        if (host is null) return;
        bool sent = false;
        void ReplyTo(string? act)
        {
            if (!sent && browser == host) Send(new { t = "reply", data.Id, value = act });
            sent = true;
        }
        var menu = Flyout(data.Items, ReplyTo);
        menu.Closed += (_, _) => ReplyTo(null);
        menu.ShowAt(host, new Point(Math.Clamp(data.At.X, 0, host.ActualWidth), Math.Clamp(data.At.Y + data.At.H, 0, host.ActualHeight)));
    }

    async Task ShowAlert(Alert data)
    {
        var host = browser;
        var input = data.Field is { } field ? new TextBox { Header = field.Label, Text = field.Value ?? "", PlaceholderText = field.Placeholder ?? "" } : null;
        var content = new StackPanel { Spacing = 12 };
        content.Children.Add(new TextBlock { Text = data.Body ?? "", TextWrapping = TextWrapping.Wrap });
        if (input != null) content.Children.Add(input);
        var cancel = data.Buttons.FirstOrDefault(b => b.Role == "cancel");
        var choices = data.Buttons.Where(b => b != cancel).ToList();
        var primary = choices.FirstOrDefault(b => b.Role == "main") ?? choices.FirstOrDefault();
        if (primary != null) choices.Remove(primary);
        var dialog = new ContentDialog
        {
            XamlRoot = root.XamlRoot, Title = data.Title, Content = content, RequestedTheme = root.ActualTheme,
            PrimaryButtonText = primary?.Label ?? "", CloseButtonText = cancel?.Label ?? "Cancel",
            DefaultButton = primary == null || primary.Role == "danger" ? ContentDialogButton.Close : ContentDialogButton.Primary
        };
        var danger = ColorFor("danger", "#CE483F");
        if (primary?.Role == "danger" && !new AccessibilitySettings().HighContrast)
        {
            var style = new Style(typeof(Button));
            style.Setters.Add(new Setter(Control.ForegroundProperty, danger));
            dialog.PrimaryButtonStyle = style;
        }
        Choice? picked = null;
        foreach (var choice in choices)
        {
            var button = new Button { Content = choice.Label, HorizontalAlignment = HorizontalAlignment.Stretch };
            if (choice.Role == "danger" && !new AccessibilitySettings().HighContrast) button.Foreground = danger;
            button.Click += (_, _) => { picked = choice; dialog.Hide(); };
            content.Children.Add(button);
        }
        await dialogs.WaitAsync();
        try
        {
            if (host != browser || root.XamlRoot == null) return;
            var result = await dialog.ShowAsync();
            if (result == ContentDialogResult.Primary) picked = primary;
            picked ??= cancel;
        }
        catch { picked = null; }
        finally { dialogs.Release(); }
        if (host != browser) return;
        object? value = picked == null ? null : input != null ? new { button = picked.Id, text = input.Text } : new { button = picked.Id };
        Send(new { t = "reply", data.Id, value });
    }
}
