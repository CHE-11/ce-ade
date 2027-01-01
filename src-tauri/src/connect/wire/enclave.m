// Only public points, signatures and ECDH results cross the Security.framework boundary.
#import <Foundation/Foundation.h>
#import <Security/Security.h>

static NSData *label(const char *tag) {
    return [NSData dataWithBytes:tag length:strlen(tag)];
}

static NSMutableDictionary *query(const char *tag) {
    return [@{
        (__bridge id)kSecClass: (__bridge id)kSecClassKey,
        (__bridge id)kSecAttrKeyType: (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
        (__bridge id)kSecAttrKeyClass: (__bridge id)kSecAttrKeyClassPrivate,
        (__bridge id)kSecAttrTokenID: (__bridge id)kSecAttrTokenIDSecureEnclave,
        (__bridge id)kSecAttrApplicationTag: label(tag)
    } mutableCopy];
}

static SecKeyRef copyKey(const char *tag) {
    NSMutableDictionary *attributes = query(tag);
    attributes[(__bridge id)kSecReturnRef] = @YES;
    CFTypeRef result = NULL;
    if (SecItemCopyMatching((__bridge CFDictionaryRef)attributes, &result) != errSecSuccess) return NULL;
    return (SecKeyRef)result;
}

int ce_generate(const char *tag) {
    @autoreleasepool {
        id access = CFBridgingRelease(SecAccessControlCreateWithFlags(NULL,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, kSecAccessControlPrivateKeyUsage, NULL));
        if (!access) return 0;
        NSDictionary *attributes = @{
            (__bridge id)kSecAttrKeyType: (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
            (__bridge id)kSecAttrKeySizeInBits: @256,
            (__bridge id)kSecAttrTokenID: (__bridge id)kSecAttrTokenIDSecureEnclave,
            (__bridge id)kSecPrivateKeyAttrs: @{
                (__bridge id)kSecAttrIsPermanent: @YES,
                (__bridge id)kSecAttrApplicationTag: label(tag),
                (__bridge id)kSecAttrAccessControl: access
            }
        };
        SecKeyRef key = SecKeyCreateRandomKey((__bridge CFDictionaryRef)attributes, NULL);
        if (!key) return 0;
        CFRelease(key);
        return 1;
    }
}

void ce_discard(const char *tag) {
    @autoreleasepool { SecItemDelete((__bridge CFDictionaryRef)query(tag)); }
}

int ce_public(const char *tag, uint8_t *out) {
    @autoreleasepool {
        SecKeyRef key = copyKey(tag);
        if (!key) return 0;
        SecKeyRef pub = SecKeyCopyPublicKey(key);
        CFRelease(key);
        if (!pub) return 0;
        NSData *data = CFBridgingRelease(SecKeyCopyExternalRepresentation(pub, NULL));
        CFRelease(pub);
        if (data.length != 65) return 0;
        [data getBytes:out length:65];
        return 1;
    }
}

size_t ce_sign(const char *tag, const uint8_t *message, size_t length, uint8_t *out) {
    @autoreleasepool {
        SecKeyRef key = copyKey(tag);
        if (!key) return 0;
        NSData *data = [NSData dataWithBytes:message length:length];
        NSData *der = CFBridgingRelease(SecKeyCreateSignature(key,
            kSecKeyAlgorithmECDSASignatureMessageX962SHA256, (__bridge CFDataRef)data, NULL));
        CFRelease(key);
        if (!der || der.length > 72) return 0;
        [der getBytes:out length:der.length];
        return der.length;
    }
}

int ce_agree(const char *tag, const uint8_t *point, uint8_t *out) {
    @autoreleasepool {
        SecKeyRef key = copyKey(tag);
        if (!key) return 0;
        NSDictionary *attributes = @{
            (__bridge id)kSecAttrKeyType: (__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
            (__bridge id)kSecAttrKeyClass: (__bridge id)kSecAttrKeyClassPublic
        };
        NSData *data = [NSData dataWithBytes:point length:65];
        SecKeyRef peer = SecKeyCreateWithData((__bridge CFDataRef)data, (__bridge CFDictionaryRef)attributes, NULL);
        if (!peer) { CFRelease(key); return 0; }
        NSData *result = CFBridgingRelease(SecKeyCopyKeyExchangeResult(key,
            kSecKeyAlgorithmECDHKeyExchangeStandard, peer, (__bridge CFDictionaryRef)@{}, NULL));
        CFRelease(peer);
        CFRelease(key);
        if (result.length != 32) return 0;
        [result getBytes:out length:32];
        return 1;
    }
}
