/* Generic bundle authenticity. No app, update, or window policy lives here. */
#include "bundle_signature.h"
#include "bundle-public-key.h"
#include <stdint.h>
#include <string.h>

static const unsigned char domain[] = "Nicotine bundle signature v1";

#ifndef _WIN32
/* CNG consumes fixed-width r||s; Security/OpenSSL consume ASN.1 DER. */
static size_t signature_der(const unsigned char raw[64], unsigned char der[72]) {
    size_t at = 2;
    for (int part = 0; part < 2; part++) {
        const unsigned char *value = raw + 32 * part;
        size_t size = 32;
        while (size > 1 && !*value) { value++; size--; }
        int pad = !!(*value & 0x80);
        der[at++] = 2; der[at++] = (unsigned char)(size + pad);
        if (pad) der[at++] = 0;
        memcpy(der + at, value, size); at += size;
    }
    der[0] = 0x30; der[1] = (unsigned char)(at - 2);
    return at;
}
#endif

#ifdef _WIN32
#include <windows.h>
#include <bcrypt.h>
int n_bundle_verify(const unsigned char *payload, size_t length, const unsigned char block[72]) {
    if (memcmp(block, "NICSIG01", 8) || length > UINT32_MAX) return 0;
    BCRYPT_ALG_HANDLE hash_algorithm = NULL, key_algorithm = NULL;
    BCRYPT_HASH_HANDLE hash = NULL;
    BCRYPT_KEY_HANDLE key = NULL;
    unsigned char digest[32];
    struct { BCRYPT_ECCKEY_BLOB header; unsigned char point[64]; } blob = {
        .header = { BCRYPT_ECDSA_PUBLIC_P256_MAGIC, 32 }
    };
    memcpy(blob.point, bundle_public_key + 1, 64);
    int ok = BCryptOpenAlgorithmProvider(&hash_algorithm, BCRYPT_SHA256_ALGORITHM, NULL, 0) >= 0 &&
        BCryptCreateHash(hash_algorithm, &hash, NULL, 0, NULL, 0, 0) >= 0 &&
        BCryptHashData(hash, (PUCHAR)domain, sizeof(domain), 0) >= 0 &&
        BCryptHashData(hash, (PUCHAR)payload, (ULONG)length, 0) >= 0 &&
        BCryptFinishHash(hash, digest, sizeof(digest), 0) >= 0 &&
        BCryptOpenAlgorithmProvider(&key_algorithm, BCRYPT_ECDSA_P256_ALGORITHM, NULL, 0) >= 0 &&
        BCryptImportKeyPair(key_algorithm, NULL, BCRYPT_ECCPUBLIC_BLOB, &key,
                            (PUCHAR)&blob, sizeof(blob), 0) >= 0 &&
        BCryptVerifySignature(key, NULL, digest, sizeof(digest), (PUCHAR)block + 8, 64, 0) >= 0;
    if (key) BCryptDestroyKey(key);
    if (hash) BCryptDestroyHash(hash);
    if (key_algorithm) BCryptCloseAlgorithmProvider(key_algorithm, 0);
    if (hash_algorithm) BCryptCloseAlgorithmProvider(hash_algorithm, 0);
    return ok;
}
#elif defined(__APPLE__)
#include <Security/Security.h>
#include <CommonCrypto/CommonDigest.h>
int n_bundle_verify(const unsigned char *payload, size_t length, const unsigned char block[72]) {
    if (memcmp(block, "NICSIG01", 8) || length > UINT32_MAX) return 0;
    unsigned char digest[32], der[72];
    CC_SHA256_CTX hash;
    CC_SHA256_Init(&hash);
    CC_SHA256_Update(&hash, domain, sizeof(domain));
    CC_SHA256_Update(&hash, payload, (CC_LONG)length);
    CC_SHA256_Final(digest, &hash);
    CFDataRef point = CFDataCreate(NULL, bundle_public_key, sizeof(bundle_public_key));
    int key_bits = 256;
    CFNumberRef size = CFNumberCreate(NULL, kCFNumberIntType, &key_bits);
    const void *names[] = { kSecAttrKeyType, kSecAttrKeyClass, kSecAttrKeySizeInBits };
    const void *values[] = { kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClassPublic, size };
    CFDictionaryRef attributes = size ? CFDictionaryCreate(NULL, names, values, 3,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks) : NULL;
    SecKeyRef key = point && attributes ? SecKeyCreateWithData(point, attributes, NULL) : NULL;
    CFDataRef data = CFDataCreate(NULL, digest, sizeof(digest));
    size_t der_size = signature_der(block + 8, der);
    CFDataRef signature = CFDataCreate(NULL, der, der_size);
    int ok = key && data && signature && SecKeyVerifySignature(key,
        kSecKeyAlgorithmECDSASignatureDigestX962SHA256, data, signature, NULL);
    if (signature) CFRelease(signature);
    if (data) CFRelease(data);
    if (key) CFRelease(key);
    if (attributes) CFRelease(attributes);
    if (point) CFRelease(point);
    if (size) CFRelease(size);
    return ok;
}
#elif defined(__ANDROID__)
static JavaVM *bundle_vm;
void n_bundle_java_environment(JNIEnv *env) { (*env)->GetJavaVM(env, &bundle_vm); }
int n_bundle_verify(const unsigned char *payload, size_t length, const unsigned char block[72]) {
    if (memcmp(block, "NICSIG01", 8) || length > INT32_MAX) return 0;
    JNIEnv *env = NULL;
    if (!bundle_vm || (*bundle_vm)->GetEnv(bundle_vm, (void **)&env, JNI_VERSION_1_6) != JNI_OK) return 0;
    if ((*env)->PushLocalFrame(env, 24) < 0) { (*env)->ExceptionClear(env); return 0; }
    int ok = 0;
    unsigned char encoded[91] = {0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,
        0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00};
    memcpy(encoded + 26, bundle_public_key, sizeof(bundle_public_key));
    unsigned char der[72];
    size_t der_size = signature_der(block + 8, der);
    /* Only platform JCA classes; no app class or JS executes during verification. */
#define REQUIRE(value) if (!(value) || (*env)->ExceptionCheck(env)) goto done
    jclass key_factory = (*env)->FindClass(env, "java/security/KeyFactory"); REQUIRE(key_factory);
    jclass key_spec = (*env)->FindClass(env, "java/security/spec/X509EncodedKeySpec"); REQUIRE(key_spec);
    jclass signature_class = (*env)->FindClass(env, "java/security/Signature"); REQUIRE(signature_class);
    jstring ec = (*env)->NewStringUTF(env, "EC"); REQUIRE(ec);
    jstring algorithm = (*env)->NewStringUTF(env, "SHA256withECDSA"); REQUIRE(algorithm);
    jmethodID factory_method = (*env)->GetStaticMethodID(env, key_factory, "getInstance", "(Ljava/lang/String;)Ljava/security/KeyFactory;"); REQUIRE(factory_method);
    jobject factory = (*env)->CallStaticObjectMethod(env, key_factory, factory_method, ec); REQUIRE(factory);
    jbyteArray public_bytes = (*env)->NewByteArray(env, sizeof(encoded)); REQUIRE(public_bytes);
    (*env)->SetByteArrayRegion(env, public_bytes, 0, sizeof(encoded), (const jbyte *)encoded);
    jmethodID constructor = (*env)->GetMethodID(env, key_spec, "<init>", "([B)V"); REQUIRE(constructor);
    jobject spec = (*env)->NewObject(env, key_spec, constructor, public_bytes); REQUIRE(spec);
    jmethodID generate = (*env)->GetMethodID(env, key_factory, "generatePublic", "(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;"); REQUIRE(generate);
    jobject public_key = (*env)->CallObjectMethod(env, factory, generate, spec); REQUIRE(public_key);
    jmethodID get_signature = (*env)->GetStaticMethodID(env, signature_class, "getInstance", "(Ljava/lang/String;)Ljava/security/Signature;"); REQUIRE(get_signature);
    jobject verifier = (*env)->CallStaticObjectMethod(env, signature_class, get_signature, algorithm); REQUIRE(verifier);
    jmethodID initialize = (*env)->GetMethodID(env, signature_class, "initVerify", "(Ljava/security/PublicKey;)V"); REQUIRE(initialize);
    (*env)->CallVoidMethod(env, verifier, initialize, public_key); REQUIRE(!(*env)->ExceptionCheck(env));
    jmethodID update = (*env)->GetMethodID(env, signature_class, "update", "([B)V"); REQUIRE(update);
    jbyteArray tag = (*env)->NewByteArray(env, sizeof(domain)); REQUIRE(tag);
    (*env)->SetByteArrayRegion(env, tag, 0, sizeof(domain), (const jbyte *)domain);
    (*env)->CallVoidMethod(env, verifier, update, tag); REQUIRE(!(*env)->ExceptionCheck(env));
    jbyteArray data = (*env)->NewByteArray(env, length); REQUIRE(data);
    (*env)->SetByteArrayRegion(env, data, 0, length, (const jbyte *)payload);
    (*env)->CallVoidMethod(env, verifier, update, data); REQUIRE(!(*env)->ExceptionCheck(env));
    jbyteArray signed_bytes = (*env)->NewByteArray(env, der_size); REQUIRE(signed_bytes);
    (*env)->SetByteArrayRegion(env, signed_bytes, 0, der_size, (const jbyte *)der);
    jmethodID verify = (*env)->GetMethodID(env, signature_class, "verify", "([B)Z"); REQUIRE(verify);
    ok = (*env)->CallBooleanMethod(env, verifier, verify, signed_bytes) == JNI_TRUE;
done:
    if ((*env)->ExceptionCheck(env)) { (*env)->ExceptionClear(env); ok = 0; }
    (*env)->PopLocalFrame(env, NULL);
    return ok;
#undef REQUIRE
}
#else
#include <openssl/evp.h>
#include <openssl/x509.h>
int n_bundle_verify(const unsigned char *payload, size_t length, const unsigned char block[72]) {
    if (memcmp(block, "NICSIG01", 8)) return 0;
    /* SubjectPublicKeyInfo: id-ecPublicKey, prime256v1, uncompressed point. */
    unsigned char encoded[91] = {0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,
        0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00};
    memcpy(encoded + 26, bundle_public_key, sizeof(bundle_public_key));
    const unsigned char *at = encoded;
    EVP_PKEY *key = d2i_PUBKEY(NULL, &at, sizeof(encoded));
    EVP_MD_CTX *context = EVP_MD_CTX_new();
    unsigned char der[72];
    size_t der_size = signature_der(block + 8, der);
    int ok = key && context && EVP_DigestVerifyInit(context, NULL, EVP_sha256(), NULL, key) == 1 &&
        EVP_DigestVerifyUpdate(context, domain, sizeof(domain)) == 1 &&
        EVP_DigestVerifyUpdate(context, payload, length) == 1 &&
        EVP_DigestVerifyFinal(context, der, der_size) == 1;
    EVP_MD_CTX_free(context); EVP_PKEY_free(key);
    return ok;
}
#endif

int n_bundle_verify_image(const unsigned char *image, size_t length) {
    if (length < 56 + N_BUNDLE_SIGNATURE_SIZE || memcmp(image + length - 8, "NICOPK05", 8)) return 0;
    const unsigned char *footer = image + length - 56;
    uint64_t stored = 0;
    for (int i = 7; i >= 0; i--) stored = (stored << 8) | footer[i];
    if (stored > length - 56 - N_BUNDLE_SIGNATURE_SIZE) return 0;
    const unsigned char *payload = footer - stored;
    return n_bundle_verify(payload, (size_t)stored + 56, payload - N_BUNDLE_SIGNATURE_SIZE);
}
