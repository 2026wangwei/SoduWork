import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.zip.ZipFile;

/** Verify the WebView payload against its source even in a mobile-only checkout. */
class VerifyConversationAssets {
    private static final String PREFIX = "assets/flutter_assets/assets/shared-conversation/";
    private static final Pattern RESOURCE = Pattern.compile("(?:href|src)=\"([a-zA-Z0-9._/-]+\\.(?:js|css))\\?v=([a-f0-9]{64})\"");

    private static byte[] read(Path generated, ZipFile apk, String name) throws IOException {
        if (apk == null) return Files.readAllBytes(generated.resolve(name));
        var entry = apk.getEntry(PREFIX + name);
        if (entry == null) throw new IOException("Missing APK asset: " + name);
        try (var stream = apk.getInputStream(entry)) { return stream.readAllBytes(); }
    }

    private static void check(boolean valid, String message) throws IOException {
        if (!valid) throw new IOException(message + ". Regenerate with node mobile/tool/build-native-conversation.cjs and rebuild.");
    }

    public static void main(String[] args) throws Exception {
        Path mobile = Path.of(args[0]);
        Path source = mobile.resolve("shared-conversation");
        Path generated = mobile.resolve("assets/shared-conversation");
        try (ZipFile apk = args.length == 2 ? new ZipFile(args[1]) : null;
             var files = Files.list(source)) {
            String entry = "native-index.html";
            byte[] html = read(generated, apk, entry);
            check(Arrays.equals(html, Files.readAllBytes(generated.resolve(entry))), "Mismatched " + entry);
            var refs = RESOURCE.matcher(new String(html, StandardCharsets.UTF_8));
            Set<String> loaded = new HashSet<>();
            var digest = MessageDigest.getInstance("SHA-256");
            while (refs.find()) {
                String name = refs.group(1);
                check(!name.contains("..") && !name.startsWith("/"), "Invalid path " + name);
                String actual = HexFormat.of().formatHex(digest.digest(read(generated, apk, name)));
                check(actual.equals(refs.group(2)), "Stale URL digest for " + name);
                loaded.add(name);
            }
            for (Path file : files.toList()) {
                String name = file.getFileName().toString();
                boolean script = name.endsWith(".js") || name.endsWith(".css");
                if (!script && !name.endsWith(".png")) continue;
                if (script) check(loaded.contains(name), "Missing entry reference for " + name);
                byte[] expected = script ? Files.readString(file).replace("\r\n", "\n").getBytes(StandardCharsets.UTF_8)
                                         : Files.readAllBytes(file);
                check(Arrays.equals(expected, read(generated, apk, name)), "Stale WebView asset " + name);
            }
            System.out.println("Verified source assets and " + loaded.size() + " indexed WebView resources.");
        }
    }
}
