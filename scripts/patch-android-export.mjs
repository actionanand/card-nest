#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const appPackage = 'com.actionanand.cardnest.app';
const javaDirectory = join('android', 'app', 'src', 'main', 'java', ...appPackage.split('.'));
const pluginPath = join(javaDirectory, 'CardNestExportPlugin.java');
const mainActivityPath = join(javaDirectory, 'MainActivity.java');
const manifestPath = join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
const filePathsPath = join(
  'android',
  'app',
  'src',
  'main',
  'res',
  'xml',
  'card_nest_file_paths.xml',
);

for (const requiredPath of [mainActivityPath, manifestPath]) {
  if (!existsSync(requiredPath)) {
    throw new Error(
      `Android project file not found: ${requiredPath}. Run "npx cap add android" first.`,
    );
  }
}

mkdirSync(javaDirectory, { recursive: true });
mkdirSync(dirname(filePathsPath), { recursive: true });

writeFileSync(
  pluginPath,
  `package ${appPackage};

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

import org.json.JSONObject;

@CapacitorPlugin(name = "CardNestExport")
public class CardNestExportPlugin extends Plugin {
  @PluginMethod
  public void exportPdf(PluginCall call) {
    String filename = call.getString("filename");
    String data = call.getString("data");
    String title = call.getString("title", "Card Nest PDF export");
    if (filename == null || filename.trim().isEmpty() || data == null || data.trim().isEmpty()) {
      call.reject("A filename and PDF data are required.");
      return;
    }
    try {
      byte[] bytes = Base64.decode(data, Base64.DEFAULT);
      if (bytes.length < 5 || bytes[0] != '%' || bytes[1] != 'P' || bytes[2] != 'D' || bytes[3] != 'F' || bytes[4] != '-') {
        call.reject("The supplied file is not a PDF.");
        return;
      }
      File file = outputFile(filename, ".pdf");
      try (FileOutputStream output = new FileOutputStream(file, false)) {
        output.write(bytes);
      }
      SavedExport saved = saveToDownloads(file, "application/pdf");
      share(saved.uri, "application/pdf", title);
      resolve(call, saved.path);
    } catch (ActivityNotFoundException error) {
      call.reject("No app can save or share this PDF.");
    } catch (Exception error) {
      call.reject("Unable to export PDF.");
    }
  }

  @PluginMethod
  public void exportCsv(PluginCall call) {
    String filename = call.getString("filename");
    String content = call.getString("content");
    String title = call.getString("title", "CardNest CSV export");
    if (filename == null || filename.trim().isEmpty() || content == null) {
      call.reject("A filename and CSV content are required.");
      return;
    }
    try {
      File file = outputFile(filename, ".csv");
      try (FileOutputStream output = new FileOutputStream(file, false)) {
        output.write(content.getBytes(StandardCharsets.UTF_8));
      }
      SavedExport saved = saveToDownloads(file, "text/csv");
      share(saved.uri, "text/csv", title);
      resolve(call, saved.path);
    } catch (ActivityNotFoundException error) {
      call.reject("No app can save or share this CSV.");
    } catch (Exception error) {
      call.reject("Unable to export CSV.");
    }
  }

  @PluginMethod
  public void shareBackup(PluginCall call) {
    String content = call.getString("content");
    new Thread(() -> prepareBackupShare(call, content), "cardnest-backup-share").start();
  }

  private void prepareBackupShare(PluginCall call, String content) {
    File file = null;
    File partial = null;
    try {
      if (!isCompleteEncryptedBackup(content)) {
        rejectBackupShare(call, "Only a complete encrypted CardNest backup can be shared.");
        return;
      }
      File directory = new File(getContext().getCacheDir(), "exports/backups");
      if (!directory.exists() && !directory.mkdirs()) throw new Exception("Unable to prepare backup.");
      cleanupExpiredBackups(directory);
      file = uniqueBackupFile(directory, call.getString("filename", "cardnest-backup"));
      partial = new File(directory, file.getName() + ".partial");
      try (FileOutputStream output = new FileOutputStream(partial, false)) {
        output.write(content.getBytes(StandardCharsets.UTF_8));
        output.getFD().sync();
      }
      if (!partial.renameTo(file)) throw new Exception("Unable to finalize encrypted backup.");
      partial = null;
      Uri uri = FileProvider.getUriForFile(
        getContext(),
        getContext().getPackageName() + ".exports.fileprovider",
        file
      );
      File completedFile = file;
      getActivity().runOnUiThread(() -> {
        try {
          if (getActivity().isFinishing() || getActivity().isDestroyed()) {
            completedFile.delete();
            call.reject("CardNest is not available to open backup sharing.");
            return;
          }
          share(uri, "application/octet-stream", "Share CardNest encrypted backup");
          call.resolve(); // This means the chooser launched, not that a provider saved the file.
        } catch (Exception error) {
          completedFile.delete();
          call.reject("Unable to open backup sharing. You can save locally instead.");
        }
      });
    } catch (Exception error) {
      if (partial != null) partial.delete();
      if (file != null) file.delete();
      rejectBackupShare(call, "Unable to prepare encrypted backup sharing. You can save locally instead.");
    }
  }

  private void rejectBackupShare(PluginCall call, String message) {
    getActivity().runOnUiThread(() -> call.reject(message));
  }

  private boolean isCompleteEncryptedBackup(String content) {
    try {
      JSONObject backup = new JSONObject(content == null ? "" : content);
      JSONObject kdf = backup.optJSONObject("kdf");
      JSONObject cipher = backup.optJSONObject("cipher");
      int version = backup.optInt("version", 0);
      if (!"cardnest-encrypted-backup".equals(backup.optString("format")) ||
          (version != 1 && version != 2) ||
          kdf == null || cipher == null ||
          !"PBKDF2-SHA256".equals(kdf.optString("algorithm")) ||
          kdf.optInt("iterations", 0) <= 0 ||
          !"AES-GCM".equals(cipher.optString("algorithm")) ||
          cipher.optString("data").isEmpty() || cipher.optString("iv").isEmpty() ||
          kdf.optString("salt").isEmpty()) return false;
      byte[] salt = android.util.Base64.decode(kdf.getString("salt"), android.util.Base64.DEFAULT);
      byte[] iv = android.util.Base64.decode(cipher.getString("iv"), android.util.Base64.DEFAULT);
      byte[] ciphertext = android.util.Base64.decode(cipher.getString("data"), android.util.Base64.DEFAULT);
      return salt.length >= 16 && iv.length == 12 && ciphertext.length > 16;
    } catch (Exception error) {
      return false;
    }
  }

  private File uniqueBackupFile(File directory, String requestedName) throws Exception {
    String name = requestedName == null ? "" : requestedName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
    if (name.endsWith(".cnbak")) name = name.substring(0, name.length() - 6);
    if (name.isEmpty()) name = "cardnest-backup";
    for (int attempt = 0; attempt < 8; attempt++) {
      File candidate = new File(directory, name + "-" + UUID.randomUUID().toString().substring(0, 8) + ".cnbak");
      if (candidate.createNewFile()) {
        if (!candidate.delete()) throw new Exception("Unable to prepare backup filename.");
        return candidate;
      }
    }
    throw new Exception("Unable to reserve a backup filename.");
  }

  private void cleanupExpiredBackups(File directory) {
    File[] oldFiles = directory.listFiles();
    long cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000;
    if (oldFiles == null) return;
    for (File old : oldFiles) {
      if (old.isFile() && old.getName().endsWith(".cnbak") && old.lastModified() < cutoff) old.delete();
    }
  }

  private File outputFile(String filename, String extension) throws Exception {
    File directory = new File(getContext().getCacheDir(), "exports");
    if (!directory.exists() && !directory.mkdirs()) {
      throw new Exception("Unable to prepare export folder.");
    }
    String name = filename.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
    if (name.isEmpty()) name = "cardnest-export" + extension;
    if (!name.toLowerCase().endsWith(extension)) name += extension;
    return new File(directory, name);
  }

  private void resolve(PluginCall call, String path) {
    JSObject result = new JSObject();
    result.put("path", path);
    call.resolve(result);
  }

  private SavedExport saveToDownloads(File source, String mimeType) throws Exception {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      ContentValues values = new ContentValues();
      values.put(MediaStore.Downloads.DISPLAY_NAME, source.getName());
      values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
      values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
      values.put(MediaStore.Downloads.IS_PENDING, 1);
      ContentResolver resolver = getContext().getContentResolver();
      Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
      if (uri == null) throw new Exception("Unable to create the Downloads file.");
      try (FileInputStream input = new FileInputStream(source); OutputStream output = resolver.openOutputStream(uri, "w")) {
        if (output == null) throw new Exception("Unable to open the Downloads file.");
        byte[] buffer = new byte[8192];
        int read;
        while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
      }
      values.clear();
      values.put(MediaStore.Downloads.IS_PENDING, 0);
      resolver.update(uri, values, null, null);
      return new SavedExport(uri, "Downloads/" + source.getName());
    }

    File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
    if (!downloads.exists() && !downloads.mkdirs()) throw new Exception("Unable to open Downloads.");
    File target = uniqueFile(downloads, source.getName());
    try (FileInputStream input = new FileInputStream(source); FileOutputStream output = new FileOutputStream(target, false)) {
      byte[] buffer = new byte[8192];
      int read;
      while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
    }
    Uri uri = FileProvider.getUriForFile(
      getContext(),
      getContext().getPackageName() + ".exports.fileprovider",
      target
    );
    return new SavedExport(uri, target.getAbsolutePath());
  }

  private File uniqueFile(File directory, String name) {
    File candidate = new File(directory, name);
    if (!candidate.exists()) return candidate;
    int dot = name.lastIndexOf('.');
    String base = dot > 0 ? name.substring(0, dot) : name;
    String ext = dot > 0 ? name.substring(dot) : "";
    int index = 1;
    while (candidate.exists()) {
      candidate = new File(directory, base + "-" + index + ext);
      index++;
    }
    return candidate;
  }

  private void share(Uri uri, String mimeType, String title) {
    Intent intent = new Intent(Intent.ACTION_SEND);
    intent.setType(mimeType);
    intent.putExtra(Intent.EXTRA_STREAM, uri);
    intent.putExtra(Intent.EXTRA_TITLE, title);
    intent.putExtra(Intent.EXTRA_SUBJECT, title);
    // Android 6+ requires ClipData for FLAG_GRANT_READ_URI_PERMISSION to propagate
    // through the chooser to any app the user selects.
    intent.setClipData(android.content.ClipData.newRawUri("", uri));
    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    Intent chooser = Intent.createChooser(intent, title);
    chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    getActivity().startActivity(chooser);
  }

  private static class SavedExport {
    final Uri uri;
    final String path;

    SavedExport(Uri uri, String path) {
      this.uri = uri;
      this.path = path;
    }
  }
}
`,
);

writeFileSync(
  filePathsPath,
  `<?xml version="1.0" encoding="utf-8"?>
<paths xmlns:android="http://schemas.android.com/apk/res/android">
    <cache-path name="card_nest_backups" path="exports/backups/" />
    <external-path name="card_nest_downloads" path="Download/" />
</paths>
`,
);

let mainActivity = readFileSync(mainActivityPath, 'utf8');
if (!/registerPlugin\(CardNestExportPlugin\.class\)/.test(mainActivity)) {
  mainActivity = mainActivity.replace(
    /super\.onCreate\(savedInstanceState\);/,
    'registerPlugin(CardNestExportPlugin.class);\n    super.onCreate(savedInstanceState);',
  );
  writeFileSync(mainActivityPath, mainActivity);
}

let manifest = readFileSync(manifestPath, 'utf8');
if (!/android:authorities="\$\{applicationId\}\.exports\.fileprovider"/.test(manifest)) {
  manifest = manifest.replace(
    /<\/application>/,
    `        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.exports.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/card_nest_file_paths" />
        </provider>
    </application>`,
  );
  writeFileSync(manifestPath, manifest);
}

console.log('CardNest native PDF and CSV export plugin patched.');
