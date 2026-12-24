import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;
import java.io.File;
import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.List;

/** Signs the app (Android refuses unsigned ones) and checks the result. args: in.apk out.apk keystore password */
public class Sign {
    public static void main(String[] a) throws Exception {
        KeyStore ks = KeyStore.getInstance("PKCS12");
        try (FileInputStream in = new FileInputStream(a[2])) { ks.load(in, a[3].toCharArray()); }
        ApkSigner.SignerConfig who = new ApkSigner.SignerConfig.Builder("app", (PrivateKey) ks.getKey("app", a[3].toCharArray()), List.of((X509Certificate) ks.getCertificate("app"))).build();
        new ApkSigner.Builder(List.of(who)).setInputApk(new File(a[0])).setOutputApk(new File(a[1])).setMinSdkVersion(29).setV1SigningEnabled(false).setV2SigningEnabled(true).setV3SigningEnabled(true).build().sign();
        ApkVerifier.Result r = new ApkVerifier.Builder(new File(a[1])).setMinCheckedPlatformVersion(29).build().verify();
        System.out.println("signature ok: " + r.isVerified() + " v2=" + r.isVerifiedUsingV2Scheme() + " v3=" + r.isVerifiedUsingV3Scheme() + " " + r.getAllErrors());
        if (!r.isVerified()) System.exit(1);
    }
}
