using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace Crosstalk;

internal sealed partial class Shell
{
#if CROSSTALK_FIXTURE
    static readonly ReplyStore replyStore = new(new MemoryOnly());
#else
    static readonly ReplyStore replyStore = new(new CredentialStore(Path.Combine(Diagnostics.Folder, "Unsent")));
#endif

    readonly DraftReceipts receipts = new();

    // An older page can accept compose without acknowledging it. Never
    // automatically retry that insertion or discard its protected backup.
    void RequestDraft(SavedReply copy)
    {
        Send(receipts.Begin(copy, session));
        replyStore.Retire(copy.Id);
    }

    void ShareDraft(Machine source, string? room, string text, DraftFile[] files)
    {
        // An upload may finish while WebView2 is reloading. Protect the
        // offer before posting it so a retry never needs the files again.
        var copy = replyStore.Keep(source, room, text, files);
        if (ready) RequestDraft(copy);
        else replyStore.Queue(copy);
    }

    internal static void ClearReplies()
    {
        try { replyStore.Clear(); } catch { }
    }

    static StackPanel ReplyCopy(string explanation, string text)
    {
        var content = new StackPanel { Spacing = 10 };
        content.Children.Add(new TextBlock { Text = explanation, TextWrapping = TextWrapping.Wrap });
        if (text.Length > 0) content.Children.Add(new TextBox { Header = "Saved text", Text = text, IsReadOnly = true,
            TextWrapping = TextWrapping.Wrap, MaxHeight = 240, AcceptsReturn = true });
        return content;
    }

    async Task ReviewFailedReplies()
    {
        try
        {
            var copies = replyStore.Read();
            if (copies.Length == 0)
            {
                await Ask("Unsent replies and drafts", "There are no saved copies on this PC.");
                return;
            }
            foreach (var copy in copies)
            {
                if (!replyStore.Contains(copy.Id)) continue;
                var panel = ReplyCopy("Check the chat before trying again. Older versions can add a draft without confirming it. This copy goes away when the chat confirms or you remove it.", copy.Text);
                if (copy.Files is { Length: > 0 } files)
                    panel.Children.Add(new TextBlock { Text = string.Join("\n", files.Select(file => file.Name)),
                        TextWrapping = TextWrapping.Wrap, MaxLines = 6, TextTrimming = TextTrimming.CharacterEllipsis });
                if (copy.Resolve(session) is { } source && ready)
                {
                    var add = new Button { Content = copy.Room != null ? "Add to original chat’s draft" :
                        $"Add to the next chat on {Computer(source)}" };
                    add.Click += (_, _) =>
                    {
                        if (!ready || copy.Resolve(session) != source) return;
                        try
                        {
                            add.IsEnabled = false;
                            if (!replyStore.Contains(copy.Id)) { add.Content = "Backup removed"; return; }
                            RequestDraft(copy);
                            add.Content = "Draft requested";
                        }
                        catch { add.Content = "Couldn’t add the draft. Try again later."; }
                    };
                    panel.Children.Add(add);
                }
                if (await Ask("Unsent replies and drafts", panel, "Remove saved copy")) replyStore.Delete(copy.Id);
            }
        }
        catch { await Ask("Couldn't finish working with saved drafts", "Reopen Unsent replies and drafts to check which copies are saved."); }
    }
}
