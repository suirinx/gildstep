package io.github.suirinx.gildstep.sync.transports

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import io.github.suirinx.gildstep.sync.NetworkPolicyId
import io.github.suirinx.gildstep.sync.protocol.SyncCrypto
import java.io.File
import java.io.FileOutputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Synced Folder / Android Storage Access Framework (`ACTION_OPEN_DOCUMENT_TREE`) SyncTransport:
 * - Zero `MANAGE_EXTERNAL_STORAGE` — operates strictly inside a user-picked SAF tree URI
 *   (or a local [File] directory for unit tests / Syncthing / Nextcloud folder sync).
 * - Uses the identical opaque `<opaque-vault-id>/{bootstrap,checkpoints,operations,heads,acknowledgements}/<random>.bin`
 *   layout as Desktop `FolderTransport.ts`.
 */
class SafFolderTransport private constructor(
    ledgerId: String,
    private val context: Context?,
    private val treeUri: Uri?,
    private val localRootDir: File?,
) : SyncTransport {

    constructor(context: Context, treeUri: Uri, ledgerId: String) : this(ledgerId, context.applicationContext, treeUri, null)

    constructor(localDirectory: File, ledgerId: String) : this(ledgerId, null, null, localDirectory)

    override val deliveryScope: String get() = localRootDir?.absolutePath ?: treeUri.toString()
    override val id: String = "folder_saf"
    override val policy: NetworkPolicyId = NetworkPolicyId.LOCAL_LAN_POLICY
    override val capabilities: SyncTransportCapabilities = SyncTransportCapabilities(
        supportsIncrementalChangeFeed = false,
        supportsResumableUpload = false,
        supportsDirectBidirectionalHttp = false,
        supportsConditionalWrite = false,
        maxBatchBytes = 256 * 1024,
    )

    val opaqueVaultId: String = SyncTransportHelpers.computeOpaqueVaultId(ledgerId, "gildstep-folder-vault")

    override suspend fun connect() = withContext(Dispatchers.IO) {
        if (localRootDir != null) {
            val vaultDir = File(localRootDir, opaqueVaultId)
            for (kind in RemoteObjectKind.entries) {
                File(vaultDir, kind.folderName).mkdirs()
            }
        } else {
            mapSafSecurityException("connect") {
                val root = requireSafRoot(requireWrite = true)
                val rootChildren = listChildrenByName(root)
                val vaultDoc = rootChildren[opaqueVaultId] ?: root.createDirectory(opaqueVaultId)
                    ?: throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Unable to create SAF vault folder")
                val vaultChildren = listChildrenByName(vaultDoc)
                for (kind in RemoteObjectKind.entries) {
                    if (vaultChildren[kind.folderName] == null) {
                        vaultDoc.createDirectory(kind.folderName)
                            ?: throw SyncTransportException(
                                SyncTransportErrorCode.NETWORK_ERROR,
                                "Unable to create SAF subfolder ${kind.folderName}",
                            )
                    }
                }
            }
        }
        Unit
    }

    override suspend fun disconnect() = Unit

    override suspend fun discoverChanges(cursor: TransportCursor): DiscoveredChanges = withContext(Dispatchers.IO) {
        val refs = mutableListOf<RemoteObjectRef>()
        if (localRootDir != null) {
            val vaultDir = File(localRootDir, opaqueVaultId)
            for (kind in RemoteObjectKind.entries) {
                val sub = File(vaultDir, kind.folderName)
                if (!sub.isDirectory) continue
                sub.listFiles { f -> f.isFile && isValidOpaqueBinName(f.name) }?.forEach { f ->
                    refs += RemoteObjectRef(
                        kind = kind,
                        objectId = "${kind.folderName}/${f.name}",
                        sizeBytes = f.length(),
                    )
                }
            }
        } else {
            mapSafSecurityException("discoverChanges") {
                val root = requireSafRoot(requireWrite = false)
                val vaultDoc = listChildrenByName(root)[opaqueVaultId]
                if (vaultDoc != null && vaultDoc.isDirectory) {
                    val subByName = listChildrenByName(vaultDoc)
                    for (kind in RemoteObjectKind.entries) {
                        val sub = subByName[kind.folderName] ?: continue
                        for (file in sub.listFiles()) {
                            val name = file.name ?: continue
                            if (!file.isFile || !isValidOpaqueBinName(name)) continue
                            refs += RemoteObjectRef(
                                kind = kind,
                                objectId = "${kind.folderName}/$name",
                                sizeBytes = file.length(),
                            )
                        }
                    }
                }
            }
        }
        DiscoveredChanges(refs = refs, nextChangeToken = null, fullRescanPerformed = true)
    }

    override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> = withContext(Dispatchers.IO) {
        connect()
        val receipts = mutableListOf<UploadReceipt>()
        if (localRootDir != null) {
            for (obj in objects) {
                SyncTransportHelpers.assertOpaqueBinFilename(obj.objectName)
                val objectId = "${obj.kind.folderName}/${obj.objectName}"
                val target = File(File(File(localRootDir, opaqueVaultId), obj.kind.folderName), obj.objectName)
                if (target.isFile && (obj.kind == RemoteObjectKind.OP_BATCH || obj.kind == RemoteObjectKind.CHECKPOINT)) {
                    receipts += UploadReceipt(objectId, obj.objectName, obj.packetSha256, alreadyExisted = true)
                    continue
                }
                val tmp = File(target.parentFile, "${obj.objectName}.tmp")
                FileOutputStream(tmp).use { fos ->
                    fos.write(obj.bytes)
                    fos.flush()
                    fos.fd.sync()
                }
                try {
                    Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE)
                } catch (_: Exception) {
                    Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
                }
                receipts += UploadReceipt(objectId, obj.objectName, obj.packetSha256, alreadyExisted = false)
            }
        } else {
            mapSafSecurityException("upload") {
                val ctx = requireNotNull(context)
                val root = requireSafRoot(requireWrite = true)
                val vaultDoc = listChildrenByName(root)[opaqueVaultId]
                    ?: throw SyncTransportException(SyncTransportErrorCode.NOT_FOUND, "SAF vault folder missing")
                val subFoldersByName = listChildrenByName(vaultDoc)
                val filesByFolderCache = hashMapOf<String, MutableMap<String, DocumentFile>>()

                for (obj in objects) {
                    SyncTransportHelpers.assertOpaqueBinFilename(obj.objectName)
                    val objectId = "${obj.kind.folderName}/${obj.objectName}"
                    val sub = subFoldersByName[obj.kind.folderName]
                        ?: throw SyncTransportException(SyncTransportErrorCode.NOT_FOUND, "SAF subfolder missing")
                    val folderFiles = filesByFolderCache.getOrPut(obj.kind.folderName) {
                        listChildrenByName(sub)
                    }
                    val existing = folderFiles[obj.objectName]
                    if (existing != null && (obj.kind == RemoteObjectKind.OP_BATCH || obj.kind == RemoteObjectKind.CHECKPOINT)) {
                        receipts += UploadReceipt(objectId, obj.objectName, obj.packetSha256, alreadyExisted = true)
                        continue
                    }
                    val writtenDoc = writeSafObjectNonDestructively(
                        ctx = ctx,
                        folder = sub,
                        existing = existing,
                        targetName = obj.objectName,
                        bytes = obj.bytes,
                    )
                    folderFiles[obj.objectName] = writtenDoc
                    receipts += UploadReceipt(objectId, obj.objectName, obj.packetSha256, alreadyExisted = false)
                }
            }
        }
        receipts
    }

    override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = withContext(Dispatchers.IO) {
        val out = mutableListOf<DownloadedSyncObject>()
        if (localRootDir != null) {
            for (ref in refs) {
                val parts = ref.objectId.split('/')
                if (parts.size != 2) continue
                val (folder, fileName) = parts[0] to parts[1]
                val f = File(File(File(localRootDir, opaqueVaultId), folder), fileName)
                if (!f.isFile) continue
                val bytes = f.readBytes()
                out += DownloadedSyncObject(
                    ref = ref,
                    bytes = bytes,
                    packetSha256 = SyncCrypto.sha256Hex(bytes),
                )
            }
        } else {
            mapSafSecurityException("download") {
                val ctx = requireNotNull(context)
                val root = requireSafRoot(requireWrite = false)
                val vaultDoc = listChildrenByName(root)[opaqueVaultId] ?: return@mapSafSecurityException
                val subFoldersByName = listChildrenByName(vaultDoc)
                val filesByFolderCache = hashMapOf<String, MutableMap<String, DocumentFile>>()

                for (ref in refs) {
                    val parts = ref.objectId.split('/')
                    if (parts.size != 2) continue
                    val (folder, fileName) = parts[0] to parts[1]
                    val sub = subFoldersByName[folder] ?: continue
                    val folderFiles = filesByFolderCache.getOrPut(folder) { listChildrenByName(sub) }
                    val doc = folderFiles[fileName] ?: continue
                    val bytes = ctx.contentResolver.openInputStream(doc.uri)?.use { it.readBytes() } ?: continue
                    out += DownloadedSyncObject(
                        ref = ref,
                        bytes = bytes,
                        packetSha256 = SyncCrypto.sha256Hex(bytes),
                    )
                }
            }
        }
        out
    }

    override suspend fun pruneObjects(refs: List<RemoteObjectRef>): Int = withContext(Dispatchers.IO) {
        var deleted = 0
        if (localRootDir != null) {
            for (ref in refs) {
                val parts = ref.objectId.split('/')
                if (parts.size != 2) continue
                val (folder, fileName) = parts[0] to parts[1]
                val f = File(File(File(localRootDir, opaqueVaultId), folder), fileName)
                if (f.delete()) deleted += 1
            }
        } else {
            mapSafSecurityException("pruneObjects") {
                val root = requireSafRoot(requireWrite = true)
                val vaultDoc = listChildrenByName(root)[opaqueVaultId] ?: return@mapSafSecurityException
                val subFoldersByName = listChildrenByName(vaultDoc)
                val filesByFolderCache = hashMapOf<String, MutableMap<String, DocumentFile>>()

                for (ref in refs) {
                    val parts = ref.objectId.split('/')
                    if (parts.size != 2) continue
                    val (folder, fileName) = parts[0] to parts[1]
                    val sub = subFoldersByName[folder] ?: continue
                    val folderFiles = filesByFolderCache.getOrPut(folder) { listChildrenByName(sub) }
                    val doc = folderFiles[fileName] ?: continue
                    if (doc.delete()) {
                        folderFiles.remove(fileName)
                        deleted += 1
                    }
                }
            }
        }
        deleted
    }

    /**
     * Writes [bytes] into [targetName] inside SAF [folder] WITHOUT destructive delete-before-create:
     * 1. Stages full bytes into a `.tmp` sibling first (if write fails, [existing] remains untouched!).
     * 2. Swaps cleanly via `.bak` rename -> promote `.tmp` -> delete `.bak` (with rollback on rename error),
     *    or falls back to in-place `"wt"` overwrite when a provider rejects `renameTo`.
     * 3. Guards against OEM `DocumentsProvider` double-extension `.bin.bin`.
     */
    private fun writeSafObjectNonDestructively(
        ctx: Context,
        folder: DocumentFile,
        existing: DocumentFile?,
        targetName: String,
        bytes: ByteArray,
    ): DocumentFile {
        val tmpName = "${targetName.removeSuffix(".bin")}.tmp"
        val stagedDoc = folder.createFile("application/octet-stream", tmpName)
        if (stagedDoc != null) {
            val wroteStaged = try {
                ctx.contentResolver.openOutputStream(stagedDoc.uri, "wt")?.use { os ->
                    os.write(bytes)
                    os.flush()
                    true
                } ?: false
            } catch (e: SecurityException) {
                runCatching { stagedDoc.delete() }
                throw e
            } catch (e: Exception) {
                runCatching { stagedDoc.delete() }
                throw SyncTransportException(
                    SyncTransportErrorCode.NETWORK_ERROR,
                    "Unable to write SAF staged file $targetName: ${e.message}",
                    cause = e,
                )
            }
            if (!wroteStaged) {
                runCatching { stagedDoc.delete() }
                throw SyncTransportException(
                    SyncTransportErrorCode.NETWORK_ERROR,
                    "Unable to open SAF output stream for staged file $targetName",
                )
            }

            if (existing == null) {
                if (renameGuardDoubleExtension(stagedDoc, targetName)) {
                    return stagedDoc
                }
                // Provider refused renameTo: create final file cleanly, write, then clean up staged temp
                runCatching { stagedDoc.delete() }
            } else {
                val bakName = "${targetName.removeSuffix(".bin")}.bak"
                val backedUp = runCatching { existing.renameTo(bakName) }.getOrDefault(false)
                if (backedUp) {
                    if (renameGuardDoubleExtension(stagedDoc, targetName)) {
                        runCatching { existing.delete() }
                        return stagedDoc
                    }
                    // Roll back backup name if promoting temp failed
                    runCatching { existing.renameTo(targetName) }
                }
                runCatching { stagedDoc.delete() }
                // Clean non-destructive in-place overwrite fallback (existing is never deleted before write!)
                ctx.contentResolver.openOutputStream(existing.uri, "wt")?.use { os ->
                    os.write(bytes)
                    os.flush()
                } ?: throw SyncTransportException(
                    SyncTransportErrorCode.NETWORK_ERROR,
                    "Unable to overwrite SAF file $targetName",
                )
                return existing
            }
        } else if (existing != null) {
            ctx.contentResolver.openOutputStream(existing.uri, "wt")?.use { os ->
                os.write(bytes)
                os.flush()
            } ?: throw SyncTransportException(
                SyncTransportErrorCode.NETWORK_ERROR,
                "Unable to overwrite SAF file $targetName",
            )
            return existing
        }

        val created = createSafFileGuardDoubleBin(folder, targetName)
            ?: throw SyncTransportException(
                SyncTransportErrorCode.NETWORK_ERROR,
                "Unable to create SAF file $targetName",
            )
        ctx.contentResolver.openOutputStream(created.uri, "wt")?.use { os ->
            os.write(bytes)
            os.flush()
        } ?: throw SyncTransportException(
            SyncTransportErrorCode.NETWORK_ERROR,
            "Unable to open SAF output stream for $targetName",
        )
        return created
    }

    private fun renameGuardDoubleExtension(doc: DocumentFile, targetName: String): Boolean {
        val renamed = runCatching { doc.renameTo(targetName) }.getOrDefault(false)
        if (!renamed) return false
        val actual = doc.name ?: return true
        if (actual == "$targetName.bin" || actual.endsWith(".bin.bin")) {
            runCatching { doc.renameTo(targetName) }
        }
        return (doc.name ?: targetName) == targetName
    }

    private fun createSafFileGuardDoubleBin(folder: DocumentFile, targetName: String): DocumentFile? {
        val created = folder.createFile("application/octet-stream", targetName) ?: return null
        val actual = created.name
        if (actual != null && (actual == "$targetName.bin" || actual.endsWith(".bin.bin"))) {
            if (!runCatching { created.renameTo(targetName) }.getOrDefault(false)) {
                runCatching { created.delete() }
                val stem = targetName.removeSuffix(".bin")
                return folder.createFile("application/octet-stream", stem)
            }
        }
        return created
    }

    private fun isValidOpaqueBinName(name: String): Boolean =
        name.endsWith(".bin") && !name.endsWith(".bin.bin") && !name.endsWith(".tmp") && !name.endsWith(".bak")

    private fun listChildrenByName(dir: DocumentFile): MutableMap<String, DocumentFile> {
        val map = HashMap<String, DocumentFile>()
        for (child in dir.listFiles()) {
            val n = child.name ?: continue
            map[n] = child
        }
        return map
    }

    private inline fun <T> mapSafSecurityException(opName: String, block: () -> T): T =
        try {
            block()
        } catch (e: SyncTransportException) {
            throw e
        } catch (e: SecurityException) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "SAF permission denied during $opName",
                retryable = false,
                cause = e,
            )
        }

    private fun requireSafRoot(requireWrite: Boolean): DocumentFile {
        val ctx = requireNotNull(context)
        val uri = requireNotNull(treeUri)
        val doc = try {
            DocumentFile.fromTreeUri(ctx, uri)
        } catch (e: SecurityException) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "SAF directory permission revoked",
                retryable = false,
                cause = e,
            )
        } catch (e: IllegalArgumentException) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "SAF directory URI is invalid or no longer accessible",
                retryable = false,
                cause = e,
            )
        } ?: throw SyncTransportException(
            SyncTransportErrorCode.AUTH_REQUIRED,
            "SAF directory permission unavailable",
            retryable = false,
        )
        val readable = try {
            doc.exists() && doc.isDirectory && doc.canRead()
        } catch (e: SecurityException) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "SAF directory read permission denied",
                retryable = false,
                cause = e,
            )
        }
        if (!readable) {
            throw SyncTransportException(
                SyncTransportErrorCode.AUTH_REQUIRED,
                "SAF directory is not readable",
                retryable = false,
            )
        }
        if (requireWrite) {
            val writable = try {
                doc.canWrite()
            } catch (e: SecurityException) {
                throw SyncTransportException(
                    SyncTransportErrorCode.AUTH_REQUIRED,
                    "SAF directory write permission denied",
                    retryable = false,
                    cause = e,
                )
            }
            if (!writable) {
                throw SyncTransportException(
                    SyncTransportErrorCode.AUTH_REQUIRED,
                    "SAF directory is not writable",
                    retryable = false,
                )
            }
        }
        return doc
    }
}
