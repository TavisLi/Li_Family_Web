import Foundation
import Security

// Values enter only through stdin; the fixed service is selected on the command line.
let roles = ["parent": "TA-MEM-REAL-001:private-r2-writer-parent", "reader": "TA-MEM-REAL-001:private-r2-writer-readback"]
#if HANDOFF_FIXTURE
guard let location = ProcessInfo.processInfo.environment["TA_MEM_FIXTURE_KEYCHAIN"],
      location.hasPrefix("/private/tmp/ta-mem-r2-handoff-prep/") else { exit(1) }
#else
let location = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Keychains/login.keychain-db").path
#endif
if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "read" {
    guard let service = roles[CommandLine.arguments[2]] else { exit(1) }
    var keychain: SecKeychain?
    guard SecKeychainOpen(location, &keychain) == errSecSuccess, let keychain else { exit(1) }
    let account = "tien-hsinglee"
    var length: UInt32 = 0
    var data: UnsafeMutableRawPointer?
    guard SecKeychainFindGenericPassword(keychain, UInt32(service.utf8.count), service,
        UInt32(account.utf8.count), account, &length, &data, nil) == errSecSuccess, let data else { exit(1) }
    FileHandle.standardOutput.write(Data(bytes: data, count: Int(length)))
    SecKeychainItemFreeContent(nil, data)
    exit(0)
}
guard CommandLine.arguments.count == 2, let service = roles[CommandLine.arguments[1]] else { exit(1) }
let raw = FileHandle.standardInput.readDataToEndOfFile()
guard raw.count <= 512, let value = try? JSONSerialization.jsonObject(with: raw) as? [String: String],
      Set(value.keys) == ["accessKeyId", "secretAccessKey"],
      let access = value["accessKeyId"], let secret = value["secretAccessKey"],
      access.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
      secret.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { exit(1) }
let account = "tien-hsinglee"
var keychain: SecKeychain?
guard SecKeychainOpen(location, &keychain) == errSecSuccess, let keychain else { exit(1) }
var item: SecKeychainItem?
let found = SecKeychainFindGenericPassword(keychain, UInt32(service.utf8.count), service,
    UInt32(account.utf8.count), account, nil, nil, &item)
let result: OSStatus = raw.withUnsafeBytes { data in
    guard let base = data.baseAddress else { return errSecParam }
    if found == errSecSuccess, let item {
        return SecKeychainItemModifyAttributesAndData(item, nil, UInt32(raw.count), base)
    }
    if found == errSecItemNotFound {
        return SecKeychainAddGenericPassword(keychain, UInt32(service.utf8.count), service,
            UInt32(account.utf8.count), account, UInt32(raw.count), base, nil)
    }
    return found
}
guard result == errSecSuccess else { exit(1) }
#if HANDOFF_FIXTURE
var length: UInt32 = 0
var passwordData: UnsafeMutableRawPointer?
let read = SecKeychainFindGenericPassword(keychain, UInt32(service.utf8.count), service,
    UInt32(account.utf8.count), account, &length, &passwordData, nil)
guard read == errSecSuccess, let passwordData else { exit(1) }
let same = Data(bytes: passwordData, count: Int(length)) == raw
SecKeychainItemFreeContent(nil, passwordData)
guard same else { exit(1) }
#endif
exit(0)
