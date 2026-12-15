package com.opus.tickets;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "RouterOs")
public class RouterOsPlugin extends Plugin {
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private JSArray pendingShareMessages;
    private int pendingShareIndex;
    private PluginCall pendingShareCall;
    private boolean awaitingShareReturn;

    @PluginMethod
    public void run(PluginCall call) {
        String host = call.getString("host", "");
        int port = call.getInt("port", 8728);
        String username = call.getString("username", "");
        String password = call.getString("password", "");
        JSArray commands = call.getArray("commands");
        if (host == null || host.isEmpty() || commands == null) {
            call.reject("Indiquez l'adresse du routeur sur le réseau.");
            return;
        }
        pool.execute(() -> {
            try {
                List<List<String>> parsed = new ArrayList<>();
                for (int i = 0; i < commands.length(); i += 1) {
                    JSONArray sentence = commands.getJSONArray(i);
                    List<String> words = new ArrayList<>();
                    for (int j = 0; j < sentence.length(); j += 1) words.add(sentence.getString(j));
                    parsed.add(words);
                }
                int timeout = call.getInt("timeout", 15000);
                if (timeout < 1000) timeout = 1000;
                if (timeout > 90000) timeout = 90000;
                List<List<Map<String, String>>> results = RouterOsClient.run(host, port, username, password, parsed, timeout);
                JSArray payload = new JSArray();
                for (List<Map<String, String>> rows : results) {
                    JSObject item = new JSObject();
                    JSArray rowArray = new JSArray();
                    for (Map<String, String> row : rows) {
                        JSONObject record = new JSONObject();
                        for (Map.Entry<String, String> entry : row.entrySet()) {
                            record.put(entry.getKey(), entry.getValue());
                        }
                        rowArray.put(record);
                    }
                    item.put("rows", rowArray);
                    payload.put(item);
                }
                JSObject response = new JSObject();
                response.put("results", payload);
                if (getActivity() == null) call.resolve(response);
                else getActivity().runOnUiThread(() -> call.resolve(response));
            } catch (Exception error) {
                String message = error.getMessage() == null
                    ? "Impossible de joindre le routeur."
                    : error.getMessage();
                if (getActivity() == null) call.reject(message);
                else getActivity().runOnUiThread(() -> call.reject(message));
            }
        });
    }

    @PluginMethod
    public void openExternal(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://") || url.startsWith("tel:"))) {
            call.reject("Adresse de mise à jour invalide.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        if (getActivity() == null) {
            call.reject("Impossible d'ouvrir le lien.");
            return;
        }
        getActivity().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void googleLogin(PluginCall call) {
        String clientId = call.getString("clientId", "");
        String challenge = call.getString("challenge", "");
        String state = call.getString("state", "tickets");
        if (clientId == null || clientId.isEmpty() || challenge == null || challenge.isEmpty() || getActivity() == null) {
            call.reject("La liaison Gmail n'est pas encore ouverte.");
            return;
        }
        call.save();
        String redirect = "http://127.0.0.1:4173/oauth.html";
        Uri auth = Uri.parse("https://accounts.google.com/o/oauth2/v2/auth").buildUpon()
            .appendQueryParameter("client_id", clientId)
            .appendQueryParameter("redirect_uri", redirect)
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("scope", "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email")
            .appendQueryParameter("code_challenge", challenge)
            .appendQueryParameter("code_challenge_method", "S256")
            .appendQueryParameter("access_type", "offline")
            .appendQueryParameter("prompt", "consent")
            .appendQueryParameter("state", state)
            .build();
        getActivity().runOnUiThread(() -> openGoogleLogin(call, auth, redirect, state));
    }

    private void openGoogleLogin(PluginCall call, Uri auth, String redirect, String state) {
        if (getActivity() == null) {
            call.reject("La liaison Gmail n'est pas encore ouverte.");
            return;
        }
        AtomicBoolean done = new AtomicBoolean(false);
        WebView webView = new WebView(getActivity());
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUserAgentString(settings.getUserAgentString().replace("; wv", "").replace("Version/4.0 ", ""));
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) cookies.setAcceptThirdPartyCookies(webView, true);
        android.app.Dialog dialog = new android.app.Dialog(getActivity(), android.R.style.Theme_DeviceDefault_Light_NoActionBar);
        LinearLayout root = new LinearLayout(getActivity());
        root.setOrientation(LinearLayout.VERTICAL);
        Button close = new Button(getActivity());
        close.setText("Fermer");
        root.addView(close, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        root.addView(webView, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        dialog.setContentView(root);
        dialog.setOnDismissListener(unused -> {
            webView.post(() -> {
                webView.stopLoading();
                webView.destroy();
            });
            if (done.compareAndSet(false, true)) call.reject("La liaison Gmail a été annulée.");
        });
        close.setOnClickListener(unused -> dialog.dismiss());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return request != null && catchGoogleReturn(request.getUrl(), call, dialog, done, redirect, state);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return catchGoogleReturn(Uri.parse(url), call, dialog, done, redirect, state);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                catchGoogleReturn(Uri.parse(url), call, dialog, done, redirect, state);
            }
        });
        dialog.show();
        webView.loadUrl(auth.toString());
    }

    private boolean catchGoogleReturn(Uri uri, PluginCall call, android.app.Dialog dialog, AtomicBoolean done, String redirect, String state) {
        if (uri == null || uri.getHost() == null) return false;
        if (!"127.0.0.1".equals(uri.getHost()) && !"localhost".equals(uri.getHost())) return false;
        String code = uri.getQueryParameter("code");
        String error = uri.getQueryParameter("error");
        String gotState = uri.getQueryParameter("state");
        if (!done.compareAndSet(false, true)) return true;
        dialog.dismiss();
        if (error != null || code == null || code.isEmpty() || !state.equals(gotState == null ? "" : gotState)) {
            call.reject("La liaison Gmail a été annulée.");
            return true;
        }
        JSObject out = new JSObject();
        out.put("code", code);
        out.put("redirect", redirect);
        call.resolve(out);
        return true;
    }

    @PluginMethod
    public void copyText(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.isEmpty() || getContext() == null) {
            call.reject("Copie impossible.");
            return;
        }
        try {
            ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            if (clipboard == null) {
                call.reject("Copie impossible.");
                return;
            }
            clipboard.setPrimaryClip(ClipData.newPlainText("Tickets", text));
            call.resolve();
        } catch (Exception error) {
            call.reject("Copie impossible.");
        }
    }

    @PluginMethod
    public void consumeOpenedInvite(PluginCall call) {
        android.app.Activity activity = getActivity();
        if (activity == null || getContext() == null) {
            call.resolve(new JSObject());
            return;
        }
        Intent intent = activity.getIntent();
        Uri data = intent != null ? intent.getData() : null;
        if (intent == null || data == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            call.resolve(new JSObject());
            return;
        }
        intent.setData(null);
        intent.setAction(Intent.ACTION_MAIN);
        pool.execute(() -> {
            JSObject result = new JSObject();
            try (java.io.InputStream stream = getContext().getContentResolver().openInputStream(data)) {
                if (stream == null) {
                    call.resolve(new JSObject());
                    return;
                }
                java.io.ByteArrayOutputStream buffer = new java.io.ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int total = 0;
                int read;
                while ((read = stream.read(chunk)) > 0) {
                    total += read;
                    if (total > 8 * 1024 * 1024) {
                        call.resolve(new JSObject());
                        return;
                    }
                    buffer.write(chunk, 0, read);
                }
                result.put("text", buffer.toString("UTF-8"));
                call.resolve(result);
            } catch (Exception error) {
                call.resolve(new JSObject());
            }
        });
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction()) || intent.getData() == null) {
            return;
        }
        android.app.Activity activity = getActivity();
        if (activity != null) activity.setIntent(intent);
        notifyListeners("inviteOpened", new JSObject());
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text", "");
        String title = call.getString("title", "Partager");
        if (text == null || text.isEmpty() || getActivity() == null) {
            call.reject("Impossible de partager.");
            return;
        }
        cancelPendingShare();
        try {
            openShareChooser(text, title);
            call.resolve();
        } catch (Exception error) {
            call.reject("Impossible de partager.");
        }
    }

    @PluginMethod
    public void shareTexts(PluginCall call) {
        JSArray messages = call.getArray("messages");
        if (messages == null || messages.length() == 0 || getActivity() == null) {
            call.reject("Impossible de partager.");
            return;
        }
        cancelPendingShare();
        pendingShareMessages = messages;
        pendingShareIndex = 0;
        pendingShareCall = call;
        call.setKeepAlive(true);
        ShareStep step = openNextShare();
        if (step == ShareStep.DONE) finishPendingShare(true);
        else if (step == ShareStep.FAILED) finishPendingShare(false);
    }

    @Override
    protected void handleOnResume() {
        if (!awaitingShareReturn) return;
        awaitingShareReturn = false;
        pendingShareIndex += 1;
        new Handler(Looper.getMainLooper()).post(() -> {
            ShareStep step = openNextShare();
            if (step == ShareStep.DONE) finishPendingShare(true);
            else if (step == ShareStep.FAILED) finishPendingShare(false);
        });
    }

    private enum ShareStep { LAUNCHED, DONE, FAILED }

    private ShareStep openNextShare() {
        JSArray messages = pendingShareMessages;
        if (pendingShareCall == null || messages == null || getActivity() == null) return ShareStep.FAILED;
        try {
            while (pendingShareIndex < messages.length()) {
                Object raw = messages.get(pendingShareIndex);
                String text = raw == null ? "" : String.valueOf(raw);
                if (!text.isEmpty()) {
                    awaitingShareReturn = true;
                    openShareChooser(text, "Partager");
                    return ShareStep.LAUNCHED;
                }
                pendingShareIndex += 1;
            }
            return ShareStep.DONE;
        } catch (Exception error) {
            return ShareStep.FAILED;
        }
    }

    private void openShareChooser(String text, String title) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_TEXT, text);
        if (title != null && !title.isEmpty()) send.putExtra(Intent.EXTRA_SUBJECT, title);
        String label = (title == null || title.isEmpty()) ? "Partager" : title;
        getActivity().startActivity(Intent.createChooser(send, label));
    }

    private void cancelPendingShare() {
        awaitingShareReturn = false;
        PluginCall previous = pendingShareCall;
        pendingShareMessages = null;
        pendingShareCall = null;
        pendingShareIndex = 0;
        if (previous == null) return;
        previous.reject("Partage interrompu.");
        if (getBridge() != null) getBridge().releaseCall(previous);
    }

    private void finishPendingShare(boolean ok) {
        awaitingShareReturn = false;
        PluginCall call = pendingShareCall;
        pendingShareMessages = null;
        pendingShareCall = null;
        pendingShareIndex = 0;
        if (call == null) return;
        if (ok) call.resolve();
        else call.reject("Impossible de partager.");
        if (getBridge() != null) getBridge().releaseCall(call);
    }

    @PluginMethod
    public void shareImage(PluginCall call) {
        String base64 = call.getString("base64", "");
        String text = call.getString("text", "");
        String name = call.getString("name", "ticket-qr.png");
        if (base64 == null || base64.isEmpty() || getActivity() == null || getContext() == null) {
            call.reject("Impossible de partager le QR.");
            return;
        }
        try {
            String raw = base64;
            int comma = raw.indexOf(',');
            if (raw.startsWith("data:") && comma >= 0) raw = raw.substring(comma + 1);
            byte[] bytes = android.util.Base64.decode(raw, android.util.Base64.DEFAULT);
            File dir = new File(getContext().getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Impossible de partager le QR.");
                return;
            }
            String safeName = (name == null || name.isEmpty()) ? "ticket-qr.png" : name.replaceAll("[\\\\/:*?\"<>|]", "_");
            File file = new File(dir, safeName);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("image/png");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            if (text != null && !text.isEmpty()) send.putExtra(Intent.EXTRA_TEXT, text);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, "Partager le ticket"));
            call.resolve();
        } catch (Exception error) {
            call.reject("Impossible de partager le QR.");
        }
    }

    @PluginMethod
    public void shareFile(PluginCall call) {
        String base64 = call.getString("base64", "");
        String name = call.getString("name", "rapport.pdf");
        String mime = call.getString("mime", "application/pdf");
        if (base64 == null || base64.isEmpty() || getActivity() == null || getContext() == null) {
            call.reject("Impossible d'enregistrer le PDF.");
            return;
        }
        try {
            String raw = base64;
            int comma = raw.indexOf(',');
            if (raw.startsWith("data:") && comma >= 0) raw = raw.substring(comma + 1);
            byte[] bytes = android.util.Base64.decode(raw, android.util.Base64.DEFAULT);
            File dir = new File(getContext().getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Impossible d'enregistrer le PDF.");
                return;
            }
            String safeName = (name == null || name.isEmpty()) ? "rapport.pdf" : name.replaceAll("[\\\\/:*?\"<>|]", "_");
            File file = new File(dir, safeName);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType(mime == null || mime.isEmpty() ? "application/pdf" : mime);
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, safeName);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, "Enregistrer le PDF"));
            call.resolve();
        } catch (Exception error) {
            call.reject("Impossible d'enregistrer le PDF.");
        }
    }

    @PluginMethod
    public void shareTextFile(PluginCall call) {
        String text = call.getString("text", "");
        String name = call.getString("name", "invitation.txt");
        boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
        boolean finish = !Boolean.FALSE.equals(call.getBoolean("finish", true));
        if (getActivity() == null || getContext() == null) {
            call.reject("Impossible de partager le fichier.");
            return;
        }
        if ((text == null || text.isEmpty()) && !finish) {
            call.reject("Fichier d'invitation vide.");
            return;
        }
        try {
            File dir = new File(getContext().getCacheDir(), "share");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Impossible de partager le fichier.");
                return;
            }
            String safeName = (name == null || name.isEmpty()) ? "invitation.txt" : name.replaceAll("[\\\\/:*?\"<>|]", "_");
            File file = new File(dir, safeName);
            if (text != null && !text.isEmpty()) {
                try (FileOutputStream out = new FileOutputStream(file, append)) {
                    out.write(text.getBytes(StandardCharsets.UTF_8));
                }
            }
            if (!finish) {
                call.resolve();
                return;
            }
            if (!file.isFile() || file.length() == 0) {
                call.reject("Fichier d'invitation vide.");
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.putExtra(Intent.EXTRA_SUBJECT, safeName);
            send.setClipData(ClipData.newRawUri("", uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Partager l'invitation");
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (Exception error) {
            call.reject("Impossible de partager le fichier.");
        }
    }

    @PluginMethod
    public void saveTextFile(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.isEmpty() || getActivity() == null || getContext() == null) {
            call.reject("Impossible d'enregistrer la copie.");
            return;
        }
        try {
            File dir = new File(getContext().getCacheDir(), "backup");
            if (!dir.exists() && !dir.mkdirs()) {
                call.reject("Impossible d'enregistrer la copie.");
                return;
            }
            File file = new File(dir, "Tickets-sauvegarde.json");
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/json");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, "Enregistrer la copie"));
            call.resolve();
        } catch (Exception error) {
            call.reject("Impossible d'enregistrer la copie.");
        }
    }

    // Copie hors WebView : survit à une mise à jour qui vide IndexedDB / localStorage.
    private File vaultFile() {
        return new File(getContext().getFilesDir(), "opus-vault.json");
    }

    @PluginMethod
    public void vaultWrite(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null) text = "";
        if (getContext() == null) {
            call.reject("Impossible d'enregistrer la copie locale.");
            return;
        }
        try {
            File file = vaultFile();
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            call.resolve();
        } catch (Exception error) {
            call.reject("Impossible d'enregistrer la copie locale.");
        }
    }

    @PluginMethod
    public void vaultRead(PluginCall call) {
        if (getContext() == null) {
            call.reject("Impossible de lire la copie locale.");
            return;
        }
        File file = vaultFile();
        if (!file.isFile()) {
            JSObject empty = new JSObject();
            empty.put("text", "");
            call.resolve(empty);
            return;
        }
        try (FileInputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int read;
            while ((read = in.read(chunk)) != -1) buffer.write(chunk, 0, read);
            JSObject result = new JSObject();
            result.put("text", buffer.toString(StandardCharsets.UTF_8.name()));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Impossible de lire la copie locale.");
        }
    }

    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        String url = call.getString("url", "");
        if (!isReleaseDownloadUrl(url, true)) {
            call.reject("Adresse de mise à jour invalide.");
            return;
        }
        if (getContext() == null) {
            call.reject("Téléchargement impossible.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            if (getActivity() != null) getActivity().startActivity(settings);
            call.reject("Autorisez Tickets à installer les mises à jour, puis touchez à nouveau Mettre à jour.");
            return;
        }
        String fileName = apkFileName(url);
        pool.execute(() -> {
            File file = new File(getContext().getCacheDir(), fileName);
            try {
                downloadRelease(url, file);
                mainHandler.post(() -> {
                    try {
                        installDownloadedApk(file);
                        call.resolve();
                    } catch (Exception error) {
                        call.reject("Impossible d'ouvrir l'installation.");
                    }
                });
            } catch (Exception error) {
                if (file.exists()) file.delete();
                String message = error.getMessage() == null
                    ? "Téléchargement impossible."
                    : error.getMessage();
                mainHandler.post(() -> call.reject(message));
            }
        });
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private void emitUpdateProgress(long received, long total) {
        JSObject event = new JSObject();
        event.put("received", received);
        event.put("total", total);
        mainHandler.post(() -> notifyListeners("updateProgress", event));
    }

    private void downloadRelease(String startUrl, File destination) throws Exception {
        String current = startUrl;
        HttpURLConnection connection = null;
        for (int hop = 0; hop < 5; hop += 1) {
            if (!isReleaseDownloadUrl(current, hop == 0)) {
                throw new Exception("Adresse de mise à jour invalide.");
            }
            connection = (HttpURLConnection) new URL(current).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(30000);
            connection.setRequestProperty("User-Agent", "Tickets");
            connection.setRequestProperty("Accept", "application/octet-stream");
            int status = connection.getResponseCode();
            if (status >= 300 && status < 400) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                connection = null;
                if (location == null || location.isEmpty()) throw new Exception("Téléchargement impossible.");
                current = new URL(new URL(current), location).toString();
                continue;
            }
            if (status != HttpURLConnection.HTTP_OK) {
                connection.disconnect();
                throw new Exception("Le fichier de mise à jour est indisponible.");
            }
            break;
        }
        if (connection == null) throw new Exception("Téléchargement impossible.");
        long total = connection.getContentLengthLong();
        if (total < 0) total = 0;
        long received = 0;
        long nextEmit = 0;
        byte[] buffer = new byte[16384];
        try (InputStream input = new BufferedInputStream(connection.getInputStream());
             FileOutputStream output = new FileOutputStream(destination)) {
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
                received += read;
                if (received >= nextEmit) {
                    emitUpdateProgress(received, total);
                    nextEmit = received + 65536;
                }
            }
        } finally {
            connection.disconnect();
        }
        emitUpdateProgress(received, total > 0 ? total : received);
    }

    private void installDownloadedApk(File file) {
        Context context = getContext();
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        if (getActivity() != null) getActivity().startActivity(intent);
        else context.startActivity(intent);
    }

    private static String apkFileName(String raw) {
        try {
            String path = new URL(raw).getPath();
            String name = path.substring(path.lastIndexOf('/') + 1);
            if (name.matches("Tickets-[A-Za-z0-9._-]+\\.apk")) return name;
        } catch (Exception ignored) {
            // Le nom retombe sur un fichier fixe.
        }
        return "Tickets-mise-a-jour.apk";
    }

    private static boolean isReleaseDownloadUrl(String raw, boolean entry) {
        try {
            URL url = new URL(raw);
            if (!"https".equalsIgnoreCase(url.getProtocol())) return false;
            String host = url.getHost() == null ? "" : url.getHost().toLowerCase();
            if (entry) {
                String path = url.getPath() == null ? "" : url.getPath();
                return "github.com".equals(host)
                    && path.matches("/bertheb39/OPUS/releases/download/v[0-9]+\\.[0-9]+(?:\\.[0-9]+)?/Tickets-[A-Za-z0-9._-]+\\.apk");
            }
            return "github.com".equals(host)
                || "objects.githubusercontent.com".equals(host)
                || "release-assets.githubusercontent.com".equals(host)
                || "github-releases.githubusercontent.com".equals(host);
        } catch (Exception error) {
            return false;
        }
    }
}
