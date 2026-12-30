using System;
using System.IO;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;

internal class Protection {
    static byte[] NewCertificate(bool signing) {
        using (var rsa = new RSACryptoServiceProvider(3072)) {
            rsa.PersistKeyInCsp = false;
            string cn = signing ? "CN=Canvas 75 Internal Publisher" : "CN=canvas75.office";
            var request = new CertificateRequest(cn, rsa, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            var usage = X509KeyUsageFlags.DigitalSignature;
            if (!signing) {
                var names = new SubjectAlternativeNameBuilder();
                names.AddDnsName("canvas75.office");
                request.CertificateExtensions.Add(names.Build());
                usage |= X509KeyUsageFlags.KeyEncipherment;
            }
            var eku = new OidCollection();
            eku.Add(new Oid(signing ? "1.3.6.1.5.5.7.3.3" : "1.3.6.1.5.5.7.3.1"));
            request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(eku, true));
            request.CertificateExtensions.Add(new X509KeyUsageExtension(usage, true));
            request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
            if (!signing) {
                // Issue one server leaf, retain only the issuer's public certificate.
                // The trust anchor is pinned inside Canvas 75, never installed in Windows.
                using (var issuerKey = new RSACryptoServiceProvider(3072)) {
                    issuerKey.PersistKeyInCsp = false;
                    var issuerRequest = new CertificateRequest("CN=Canvas 75 Office Issuer", issuerKey, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                    issuerRequest.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, true, 0, true));
                    issuerRequest.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
                    issuerRequest.CertificateExtensions.Add(new X509SubjectKeyIdentifierExtension(issuerRequest.PublicKey, false));
                    var start = DateTimeOffset.UtcNow.AddMinutes(-1);
                    var end = DateTimeOffset.UtcNow.AddYears(5);
                    using (var issuer = issuerRequest.CreateSelfSigned(start, end.AddDays(1)))
                    using (var leaf = request.Create(issuer, start, end, Guid.NewGuid().ToByteArray()))
                    using (var server = leaf.CopyWithPrivateKey(rsa))
                    using (var ca = new X509Certificate2(issuer.RawData)) {
                        var chain = new X509Certificate2Collection();
                        chain.Add(server);
                        chain.Add(ca);
                        return chain.Export(X509ContentType.Pfx, "");
                    }
                }
            }
            using (var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-1), DateTimeOffset.UtcNow.AddYears(5))) {
                return cert.Export(X509ContentType.Pfx, "");
            }
        }
    }
    static int Main(string[] args) {
        try {
            var scope=DataProtectionScope.CurrentUser;
            if (args[0]=="seal" || args[0]=="open") {
                var bytes=Convert.FromBase64String(Console.In.ReadToEnd());
                var result=args[0]=="seal" ? ProtectedData.Protect(bytes,null,scope) : ProtectedData.Unprotect(bytes,null,scope);
                Console.Write(Convert.ToBase64String(result));
                return 0;
            }
            if (args[0]!="tls" && args[0]!="sign") return 1;
            var file=args[1];
            if (!File.Exists(file)) {
                var encrypted=ProtectedData.Protect(NewCertificate(args[0]=="sign"),null,scope);
                using (var output=File.Open(file,FileMode.CreateNew,FileAccess.Write)) output.Write(encrypted,0,encrypted.Length);
            }
            var pfx=ProtectedData.Unprotect(File.ReadAllBytes(file),null,scope);
            using (var cert = new X509Certificate2(pfx,"",X509KeyStorageFlags.UserKeySet)) {
                if (cert.NotAfter <= DateTime.Now) return 2;
                if (args[0]=="tls") {
                    var chain = new X509Certificate2Collection();
                    chain.Import(pfx,"",X509KeyStorageFlags.UserKeySet);
                    foreach (var item in chain) if (!item.HasPrivateKey && item.Subject==cert.Issuer) {
                        Console.Write(Convert.ToBase64String(item.RawData)+"."+Convert.ToBase64String(pfx));return 0;
                    }
                    return 3;
                }
                Console.Write(Convert.ToBase64String(cert.RawData));
            }
            return 0;
        } catch (Exception error) { Console.Error.WriteLine(error.GetType().Name); return 1; }
    }
}
