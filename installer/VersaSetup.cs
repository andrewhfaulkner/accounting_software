using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Windows.Forms;

class VersaSetup {
  const string Feed = "https://github.com/andrewhfaulkner/accounting_software/releases/latest/download/latest.yml";

  [STAThread]
  static void Main() {
    try {
      ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
      string yml;
      using (var client = Client()) yml = client.DownloadString(Feed);
      Match version = Regex.Match(yml, "(?m)^version:\\s*['\"]?([^'\"\\s]+)");
      Match pathLine = Regex.Match(yml, "(?m)^path:\\s*['\"]?([^'\"\\s]+)");
      string name = pathLine.Success ? pathLine.Groups[1].Value : "";
      if (name.IndexOf("portable", StringComparison.OrdinalIgnoreCase) < 0) {
        if (!version.Success) throw new Exception("The GitHub release has no portable Versa.");
        name = "Versa-" + version.Groups[1].Value + "-portable.exe";
      }
      string url = Feed.Substring(0, Feed.LastIndexOf('/') + 1) + name;
      string folder = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
      string dest = Path.Combine(folder, name);
      string temp = dest + ".download";
      using (var client = Client()) client.DownloadFile(url, temp);
      if (File.Exists(dest)) File.Delete(dest);
      File.Move(temp, dest);
      Process.Start(new ProcessStartInfo { FileName = dest, UseShellExecute = true });
    } catch (Exception ex) {
      MessageBox.Show(ex.Message, "Versa");
    }
  }

  static WebClient Client() {
    var client = new WebClient();
    client.Headers[HttpRequestHeader.UserAgent] = "VersaSetup";
    return client;
  }
}
