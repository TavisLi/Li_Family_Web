import Foundation
import Security
import CryptoKit

// Only the approved case and account are passed as arguments; secret bytes use stdin/stdout.
guard CommandLine.arguments.count == 6 else { exit(1) }
let mode = CommandLine.arguments[1], role = CommandLine.arguments[2]
let caseId = CommandLine.arguments[3], account = CommandLine.arguments[4]
let scopeFingerprint = CommandLine.arguments[5]
let isR2 = ["parent", "reader"].contains(role) && ["read", "write"].contains(mode)
let isImportRead = ["admin", "family"].contains(role) && mode == "read"
let isImportPair = role == "import" && mode == "write-pair"
guard isR2 || isImportRead || isImportPair,
      caseId.range(of: "^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$", options: .regularExpression) != nil,
      account.range(of: "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$", options: .regularExpression) != nil,
      scopeFingerprint.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { exit(1) }
func importService(_ actor: String) -> String { caseId + ":import-" + actor + ":" + scopeFingerprint }
let service = isImportRead ? importService(role) :
    caseId + ":private-r2-writer-" + (role == "reader" ? "readback" : "parent") + ":" + scopeFingerprint
#if HANDOFF_FIXTURE
guard let location = ProcessInfo.processInfo.environment["TA_MEM_FIXTURE_KEYCHAIN"],
      location.hasPrefix("/private/tmp/ta-mem-r2-handoff-prep/") else { exit(1) }
#else
let location = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Keychains/login.keychain-db").path
#endif
var keychain: SecKeychain?
guard SecKeychainOpen(location, &keychain) == errSecSuccess, let keychain else { exit(1) }
if mode == "read" {
    var length: UInt32 = 0
    var data: UnsafeMutableRawPointer?
    guard SecKeychainFindGenericPassword(keychain, UInt32(service.utf8.count), service,
        UInt32(account.utf8.count), account, &length, &data, nil) == errSecSuccess, let data else { exit(1) }
    FileHandle.standardOutput.write(Data(bytes: data, count: Int(length)))
    SecKeychainItemFreeContent(nil, data)
    exit(0)
}
let raw = FileHandle.standardInput.readDataToEndOfFile()
if isImportPair {
    guard raw.count <= 512, let values = try? JSONSerialization.jsonObject(with: raw) as? [String: String],
          Set(values.keys) == ["admin", "family"], values["admin"] != values["family"] else { exit(1) }
    let roles = ["admin", "family"]
    let entries = roles.compactMap { actor -> (String, Data)? in
        guard let token = values[actor], token.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              let data = try? JSONSerialization.data(withJSONObject: ["session": token]) else { return nil }
        return (importService(actor), data)
    }
    guard entries.count == roles.count else { exit(1) }
    var created: [SecKeychainItem] = []
    for (name, bytes) in entries {
        var item: SecKeychainItem?
        let result: OSStatus = bytes.withUnsafeBytes { data in
            guard let base = data.baseAddress else { return errSecParam }
            return SecKeychainAddGenericPassword(keychain, UInt32(name.utf8.count), name,
                UInt32(account.utf8.count), account, UInt32(bytes.count), base, &item)
        }
        guard result == errSecSuccess, let item else {
            for entry in created.reversed() { _ = SecKeychainItemDelete(entry) }
            exit(1)
        }
        created.append(item)
    }
    exit(0)
}
guard raw.count <= 512, let value = try? JSONSerialization.jsonObject(with: raw) as? [String: String],
      Set(value.keys) == ["accessKeyId", "secretAccessKey"],
      let access = value["accessKeyId"], let secret = value["secretAccessKey"],
      access.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
      secret.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { exit(1) }
// Reserve each credential identity for exactly one scope and role in this Keychain.
let accessDigest = SHA256.hash(data: Data(access.utf8)).map { String(format: "%02x", $0) }.joined()
let markerService = "li-family-web:r2-identity:" + accessDigest
let markerAccount = "scope-binding"
let binding = Data((scopeFingerprint + ":" + role).utf8)
let markerAttributes: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: markerService, kSecAttrAccount as String: markerAccount,
    kSecAttrGeneric as String: binding, kSecValueData as String: Data([0]), kSecUseKeychain as String: keychain]
let markerResult = SecItemAdd(markerAttributes as CFDictionary, nil)
if markerResult == errSecDuplicateItem {
    let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: markerService, kSecAttrAccount as String: markerAccount,
        kSecMatchSearchList as String: [keychain], kSecReturnAttributes as String: true,
        kSecMatchLimit as String: kSecMatchLimitOne]
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
          let attrs = result as? [String: Any], let existing = attrs[kSecAttrGeneric as String] as? Data,
          existing == binding else { exit(1) }
} else if markerResult != errSecSuccess { exit(1) }
var item: SecKeychainItem?
let found = SecKeychainFindGenericPassword(keychain, UInt32(service.utf8.count), service,
    UInt32(account.utf8.count), account, nil, nil, &item)
let result: OSStatus = raw.withUnsafeBytes { data in
    guard let base = data.baseAddress else { return errSecParam }
    if found == errSecSuccess, let item { return SecKeychainItemModifyAttributesAndData(item, nil, UInt32(raw.count), base) }
    if found == errSecItemNotFound {
        return SecKeychainAddGenericPassword(keychain, UInt32(service.utf8.count), service,
            UInt32(account.utf8.count), account, UInt32(raw.count), base, nil)
    }
    return found
}
exit(result == errSecSuccess ? 0 : 1)
