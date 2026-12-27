using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.System;
using Windows.UI;
using Windows.UI.ViewManagement;

namespace Crosstalk;

internal sealed partial class Shell
{
    const double PaneWidth = 340;
    readonly ColumnDefinition paneSpace = new() { Width = new GridLength(0) };
    readonly Border paneHost = new()
    {
        Width = PaneWidth, HorizontalAlignment = HorizontalAlignment.Left, Visibility = Visibility.Collapsed
    };
    readonly Border paneShade = new()
    {
        Background = new SolidColorBrush(Color.FromArgb(77, 0, 0, 0)), Visibility = Visibility.Collapsed
    };
    bool widePaneOpen = true;
    bool PaneOpen => paneHost.Visibility == Visibility.Visible;

    void SetupNavigation()
    {
        // Keep the populated NavigationView permanently in Left mode.
        // Switching its internal pane during a theme change can crash WinUI.
        // The WebView2 and header always stay under their own sibling grid.
        var workspace = new Grid();
        workspace.ColumnDefinitions.Add(paneSpace);
        workspace.ColumnDefinitions.Add(StretchColumn());
        Place(workspace, body, column: 1);
        Place(workspace, paneShade);
        Grid.SetColumnSpan(paneShade, 2);
        paneHost.Child = sidebar;
        Place(workspace, paneHost);
        Grid.SetColumnSpan(paneHost, 2);
        Place(root, workspace, 1);
        browserSlot.SizeChanged += (_, _) => State();
        title.PaneToggleRequested += (_, _) =>
        {
            if (!shellVisible || chrome?.Screen.Modal == true) return;
            SetPaneOpen(!PaneOpen);
            if (compact && PaneOpen)
                DispatcherQueue.TryEnqueue(() =>
                {
                    if (compact && PaneOpen && sidebar.SelectedItem is NavigationViewItem current)
                        current.Focus(FocusState.Programmatic);
                });
        };
        paneShade.Tapped += (_, args) =>
        {
            args.Handled = true;
            SetPaneOpen(false);
        };
        root.PreviewKeyDown += (_, args) =>
        {
            if (args.Key != VirtualKey.Escape || !compact || !PaneOpen) return;
            args.Handled = true;
            SetPaneOpen(false);
            browser?.Focus(FocusState.Keyboard);
        };
        body.GettingFocus += (_, args) =>
        {
            if (compact && PaneOpen) args.TryCancel();
        };
        sidebar.ItemInvoked += (_, args) =>
        {
            if (args.InvokedItemContainer?.Tag is string act) InvokeRow(act);
        };
    }

    void SetPaneOpen(bool open)
    {
        if (!shellVisible) return;
        if (!compact) widePaneOpen = open;
        LayoutPane(open);
    }

    void LayoutPane(bool open)
    {
        bool visible = shellVisible && open;
        bool overlay = visible && compact;
        bool inline = visible && !compact;
        paneSpace.Width = new GridLength(inline ? PaneWidth : 0);
        paneHost.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
        paneShade.Visibility = overlay ? Visibility.Visible : Visibility.Collapsed;
        body.IsHitTestVisible = !overlay;
        body.BorderThickness = inline ? new Thickness(1, 1, 0, 0) : new Thickness(0);
        body.CornerRadius = inline ? new CornerRadius(8, 0, 0, 0) : new CornerRadius(0);
        PaneColors();
    }

    void PaneColors()
    {
        bool dark = root.ActualTheme == ElementTheme.Dark;
        bool highContrast = new AccessibilitySettings().HighContrast;
        var ui = new UISettings();
        var background = highContrast ? ui.GetColorValue(UIColorType.Background) :
            dark ? Color.FromArgb(255, 32, 32, 32) : Color.FromArgb(255, 243, 243, 243);
        paneHost.Background = compact && PaneOpen ? ColorFor("panel") ?? new SolidColorBrush(background) : null;
        var stroke = highContrast ? ui.GetColorValue(UIColorType.Foreground) :
            dark ? Color.FromArgb(25, 255, 255, 255) : Color.FromArgb(22, 0, 0, 0);
        body.BorderBrush = ColorFor("line") ?? new SolidColorBrush(stroke);
    }
}
