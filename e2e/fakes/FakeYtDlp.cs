// Fake yt-dlp for the e2e tests. Compiled at test setup with the .NET Framework csc.exe that ships with Windows
// (no package install) into e2e/.run/<runid>/bin/yt-dlp.exe, and set as the test backend's ytdlp_path.
// A real executable, so the backend starts it with CreateProcess and no cmd.exe ever reads the arguments
// (& | < > in an argument stay plain text). It never touches the network.
//
// Behaviour by the video id (always 11 chars [A-Za-z0-9_-]) found after "--":
//   contains "nosubs" -> metadata without any subtitles
//   contains "fail"   -> "ERROR: ... no longer available", exit 1
//   contains "slowex" -> subtitle extraction sleeps 12 s first (to test Stop)
//   contains "slowdl" -> the download sleeps 12 s, writing <id>.mp4.part first (to test Stop)
//   contains "slowllm"-> subtitles carry the word E2E_SLOW (the fake Ollama then answers slowly)
//   contains "xss"    -> subtitles carry E2E_XSS (the fake Ollama then answers with HTML in the mind map)
//   anything else     -> English subtitles, a short video
// Every call is appended to <dir of this exe>/calls.log (one line, the arguments as received) for the tests to read.
using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;

public static class FakeYtDlp
{
    static string Esc(string s)
    {
        var b = new StringBuilder();
        foreach (char c in s)
        {
            if (c == '"' || c == '\\') { b.Append('\\').Append(c); }
            else if (c < ' ') { b.AppendFormat("\\u{0:x4}", (int)c); }
            else b.Append(c);
        }
        return b.ToString();
    }

    static string InfoJson(string id, bool subs)
    {
        string subsJson = subs ? "{\"en\": [{\"ext\": \"vtt\", \"url\": \"https://example.invalid/sub.vtt\"}]}" : "{}";
        return "{\"id\": \"" + Esc(id) + "\", \"title\": \"E2E video " + Esc(id) + "\", \"uploader\": \"E2E Channel\", " +
               "\"channel\": \"E2E Channel\", \"channel_id\": \"UCe2e\", \"duration\": 61, \"upload_date\": \"20260101\", " +
               "\"view_count\": 1, \"description\": \"Synthetic test video.\", \"thumbnail\": null, \"language\": \"en\", " +
               "\"subtitles\": " + subsJson + ", \"automatic_captions\": {}}";
    }

    static string Vtt(string id)
    {
        string extra = id.Contains("slowllm") ? " E2E_SLOW" : (id.Contains("xss") ? " E2E_XSS" : "");
        var b = new StringBuilder("WEBVTT\n\n");
        string[] lines = {
            "Hello and welcome to this synthetic test video.",
            "Today we talk about testing a small web application.",
            "First we add a link to the queue and wait for it.",
            "Then we read the text, the summary and the mind map.",
            "Finally we check that nothing touched the real data." + extra,
        };
        for (int i = 0; i < lines.Length; i++)
        {
            b.AppendFormat("00:00:{0:00}.000 --> 00:00:{1:00}.000\n{2}\n\n", i * 10, i * 10 + 9, lines[i]);
        }
        return b.ToString();
    }

    static int Main(string[] args)
    {
        string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
        string dir = Path.GetDirectoryName(self);
        try { File.AppendAllText(Path.Combine(dir, "calls.log"), string.Join(" ␟ ", args) + "\n", Encoding.UTF8); } catch { }

        var a = new List<string>(args);
        if (a.Contains("--version")) { Console.WriteLine("2026.01.01-e2e"); return 0; }

        int dd = a.IndexOf("--");
        if (dd < 0 || dd == a.Count - 1) { Console.Error.WriteLine("ERROR: fake yt-dlp: no URL after --"); return 2; }
        string url = a[dd + 1];
        int vi = url.IndexOf("v=");
        string id = vi >= 0 ? url.Substring(vi + 2) : url.Substring(url.LastIndexOf('/') + 1);
        if (id.Length > 11) id = id.Substring(0, 11);

        string outTpl = null;
        int oi = a.IndexOf("-o");
        if (oi >= 0 && oi + 1 < a.Count) outTpl = a[oi + 1];

        if (id.Contains("fail"))
        {
            Console.Error.WriteLine("ERROR: [youtube] " + id + ": This video is no longer available");
            return 1;
        }
        bool subs = !id.Contains("nosubs");
        Console.OutputEncoding = new UTF8Encoding(false);

        if (a.Contains("--skip-download"))
        {
            if (a.Contains("--write-subs"))
            {
                if (id.Contains("slowex")) Thread.Sleep(12000);
                if (subs && outTpl != null)
                {
                    string lang = "en";
                    int li = a.IndexOf("--sub-lang");
                    if (li >= 0 && li + 1 < a.Count) lang = a[li + 1];
                    File.WriteAllText(outTpl + "." + lang + ".vtt", Vtt(id), new UTF8Encoding(false));
                }
            }
            Console.WriteLine(InfoJson(id, subs));
            return 0;
        }

        // audio (-x) or video download: the template is <dir>/<id>.%(ext)s
        if (outTpl == null) { Console.Error.WriteLine("ERROR: fake yt-dlp: no -o"); return 2; }
        bool audio = a.Contains("-x");
        string ext = audio ? "mp3" : "mp4";
        string target = outTpl.Replace("%(id)s", id).Replace("%(ext)s", ext).Replace("%%", "%");
        Directory.CreateDirectory(Path.GetDirectoryName(target));
        byte[] data = new byte[4096 + id.Length];
        for (int i = 0; i < data.Length; i++) data[i] = (byte)(i % 251);
        if (id.Contains("slowdl"))
        {
            string part = target + ".part";
            File.WriteAllBytes(part, data);
            Thread.Sleep(12000);
            File.Delete(part);
        }
        File.WriteAllBytes(target, data);
        if (a.Contains("--print-json")) Console.WriteLine(InfoJson(id, subs));
        return 0;
    }
}
