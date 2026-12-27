namespace Crosstalk;

// Win32 virtual-key codes. Do not turn an unknown modifier into a less restrictive shortcut.
public readonly record struct Shortcut(int Key, bool Control, bool Shift, bool Alt)
{
    public static Shortcut? Parse(string? chord)
    {
        if (string.IsNullOrWhiteSpace(chord) || chord.Length > 60) return null;
        var parts = chord.ToLowerInvariant().Replace("++", "+plus").Split('+');
        bool ctrl = false, shift = false, alt = false;
        foreach (var part in parts[..^1])
            switch (part)
            {
                case "mod" or "ctrl": ctrl = true; break;
                case "shift": shift = true; break;
                case "alt": alt = true; break;
                default: return null;
            }
        var key = parts[^1];
        var code = key switch
        {
            "tab" => 9, "enter" or "return" => 13, "esc" or "escape" => 27, "space" => 32,
            "pageup" => 33, "pagedown" => 34, "end" => 35, "home" => 36,
            "left" or "arrowleft" => 37, "up" or "arrowup" => 38, "right" or "arrowright" => 39,
            "down" or "arrowdown" => 40, "delete" => 46, "backspace" => 8,
            "=" or "plus" => 187, "," => 188, "-" => 189, "." => 190, "/" => 191, "[" => 219, "]" => 221,
            _ when key.Length == 1 && char.IsAsciiLetterOrDigit(key[0]) => (int)char.ToUpperInvariant(key[0]),
            _ when key.StartsWith('f') && int.TryParse(key[1..], out int i) && i is >= 1 and <= 12 => 111 + i,
            _ => 0
        };
        return code == 0 || !ctrl && !alt && code is not (>= 112 and <= 123)
            ? null : new Shortcut(code, ctrl, shift, alt);
    }
}
