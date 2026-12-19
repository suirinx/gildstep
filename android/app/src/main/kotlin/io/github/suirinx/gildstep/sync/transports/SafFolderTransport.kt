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
            val root = requireSafRoot()
            val vaultDoc = root.findFile(opaqueVaultId) ?: root.createDirectory(opaqueVaultId)
                ?: throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Unable to create SAF vault folder")
            for (kind in RemoteObjectKind.entries) {
                vaultDoc.findFile(kind.folderName) ?: vaultDoc.createDirectory(kind.folderName)
                    ?: throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Unable to create SAF subfolder ${kind.folderName}")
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
                sub.listFiles { f -> f.isFile && f.name.endsWith(".bin") }?.forEach { f ->
                    refs += RemoteObjectRef(
                        kind = kind,
                        objectId = "${kind.folderName}/${f.name}",
                        sizeBytes = f.length(),
                    )
                }
            }
        } else {
            val root = requireSafRoot()
            val vaultDoc = root.findFile(opaqueVaultId)
            if (vaultDoc != null && vaultDoc.isDirectory) {
                for (kind in RemoteObjectKind.entries) {
                    val sub = vaultDoc.findFile(kind.folderName) ?: continue
                    for (file in sub.listFiles()) {
                        val name = file.name ?: continue
                        if (!file.isFile || !name.endsWith(".bin")) continue
                        refs += RemoteObjectRef(
                            kind = kind,
                            objectId = "${kind.folderName}/$name",
                            sizeBytes = file.length(),
                        )
                    }
                }
            }
        }
        DiscoveredChanges(refs = refs, nextChangeToken = null, fullRescanPerformed = true)
    }

    override suspend fun upload(objects: List<EncryptedSyncObject>): List<UploadReceipt> = withContext(Dispatchers.IO) {
        connect()
        val receipts = mutableListOf<UploadReceipt>()
        for (obj in objects) {
            SyncTransportHelpers.assertOpaqueBinFilename(obj.objectName)
            val objectId = "${obj.kind.folderName}/${obj.objectName}"
            if (localRootDir != null) {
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
            } else {
                val ctx = requireNotNull(context)
                val vaultDoc = requireSafRoot().findFile(opaqueVaultId)
                    ?: throw SyncTransportException(SyncTransportErrorCode.NOT_FOUND, "SAF vault folder missing")
                val sub = vaultDoc.findFile(obj.kind.folderName)
                    ?: throw SyncTransportException(SyncTransportErrorCode.NOT_FOUND, "SAF subfolder missing")
                val existing = sub.findFile(obj.objectName)
                if (existing != null && (obj.kind == RemoteObjectKind.OP_BATCH || obj.kind == RemoteObjectKind.CHECKPOINT)) {
                    receipts += UploadReceipt(objectId, obj.objectName, obj.packetSha256, alreadyExisted = true)
                    continue
                }
                existing?.delete()
                val created = sub.createFile("application/octet-stream", obj.objectName)
                    ?: throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Unable to create SAF file ${obj.objectName}")
                ctx.contentResolver.openOutputStream(created.uri, "w")?.use { os ->
                    os.write(obj.bytes)
                    os.flush()
                } ?: throw SyncTransportException(SyncTransportErrorCode.NETWORK_ERROR, "Unable to open SAF output stream")
                receipts += UploadReceipt(objectId, obj.objectName, obj.packetSha256, alreadyExisted = false)
            }
        }
        receipts
    }

    override suspend fun download(refs: List<RemoteObjectRef>): List<DownloadedSyncObject> = withContext(Dispatchers.IO) {
        val out = mutableListOf<DownloadedSyncObject>()
        for (ref in refs) {
            val parts = ref.objectId.split('/')
            if (parts.size != 2) continue
            val (folder, fileName) = parts[0] to parts[1]
            val bytes = if (localRootDir != null) {
                val f = File(File(File(localRootDir, opaqueVaultId), folder), fileName)
                if (!f.isFile) continue
                f.readBytes()
            } else {
                val ctx = requireNotNull(context)
                val doc = requireSafRoot().findFile(opaqueVaultId)?.findFile(folder)?.findFile(fileName) ?: continue
                ctx.contentResolver.openInputStream(doc.uri)?.use { it.readBytes() } ?: continue
            }
            out += DownloadedSyncObject(
                ref = ref,
                bytes = bytes,
                packetSha256 = SyncCrypto.sha256Hex(bytes),
            )
        }
        out
    }

    override suspend fun pruneObjects(refs: List<RemoteObjectRef>): Int = withContext(Dispatchers.IO) {
        var deleted = 0
        for (ref in refs) {
            val parts = ref.objectId.split('/')
            if (parts.size != 2) continue
            val (folder, fileName) = parts[0] to parts[1]
            if (localRootDir != null) {
                val f = File(File(File(localRootDir, opaqueVaultId), folder), fileName)
                if (f.delete()) deleted += 1
            } else {
                val doc = requireSafRoot().findFile(opaqueVaultId)?.findFile(folder)?.findFile(fileName)
                if (doc != null && doc.delete()) deleted += 1
            }
        }
        deleted
    }

    private fun requireSafRoot(): DocumentFile {
        val ctx = requireNotNull(context)
        val uri = requireNotNull(treeUri)
        return DocumentFile.fromTreeUri(ctx, uri)
            ?: throw SyncTransportException(SyncTransportErrorCode.AUTH_REQUIRED, "SAF directory permission unavailable")
    }
}
