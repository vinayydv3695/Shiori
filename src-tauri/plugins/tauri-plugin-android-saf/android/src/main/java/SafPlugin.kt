package com.tauri.shiori.saf

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import android.view.WindowManager
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.JSObject
import app.tauri.plugin.JSArray
import app.tauri.plugin.Plugin
import app.tauri.plugin.Invoke
import java.io.File
import java.io.FileOutputStream
import androidx.documentfile.provider.DocumentFile

@TauriPlugin
class SafPlugin(private val activity: Activity): Plugin(activity) {

    @Command
    fun selectFolder(invoke: Invoke) {
        launchFolderPicker(invoke)
    }

    @Command
    fun selectFiles(invoke: Invoke) {
        launchFilePicker(invoke)
    }

    /**
     * Reports whether the standard Android "Files and media" runtime permission is currently
     * granted. This is a UX nudge only — the SAF folder/file pickers (ACTION_OPEN_DOCUMENT_TREE /
     * ACTION_OPEN_DOCUMENT) do NOT require this permission to work, since picking a folder/file
     * is itself the access grant. Callers must not gate the picker on this result.
     */
    @Command
    fun checkStoragePermission(invoke: Invoke) {
        val ret = JSObject()
        ret.put("granted", hasStoragePermission())
        invoke.resolve(ret)
    }

    @Command
    fun requestStoragePermission(invoke: Invoke) {
        if (hasStoragePermission()) {
            val ret = JSObject()
            ret.put("granted", true)
            invoke.resolve(ret)
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
                intent.data = Uri.parse("package:" + activity.packageName)
                activity.startActivity(intent)
                
                val ret = JSObject()
                ret.put("granted", false)
                ret.put("requested", true)
                invoke.resolve(ret)
                return
            } catch (e: Exception) {
                // Fallback to normal settings if manage app files intent fails
                val intent = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                activity.startActivity(intent)
                
                val ret = JSObject()
                ret.put("granted", false)
                ret.put("requested", true)
                invoke.resolve(ret)
                return
            }
        }

        val permissions = if (Build.VERSION.SDK_INT >= 33) {
            arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO, Manifest.permission.READ_MEDIA_AUDIO)
        } else {
            arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }

        activity.requestPermissions(permissions, 9999)
        
        val ret = JSObject()
        ret.put("granted", false)
        ret.put("requested", true)
        invoke.resolve(ret)
    }

    /**
     * Opens the app's own "App info" system Settings screen (ACTION_APPLICATION_DETAILS_SETTINGS,
     * scoped to this app's package) so the user can grant storage/media permissions manually.
     */
    @Command
    fun openAppSettings(invoke: Invoke) {
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
            intent.data = Uri.fromParts("package", activity.packageName, null)
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (e: Exception) {
            invoke.reject("Failed to open app settings: ${e.message}")
        }
    }

    private fun hasStoragePermission(): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager()
        }
        return ContextCompat.checkSelfPermission(activity, Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
    }

    private fun launchFilePicker(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
        intent.addCategory(Intent.CATEGORY_OPENABLE)
        intent.type = "*/*"
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.runOnUiThread {
            try {
                startActivityForResult(invoke, intent, "safFilesResult")
            } catch (e: Exception) {
                invoke.reject("Failed to open file picker: ${e.message}")
            }
        }
    }

    private fun launchFolderPicker(invoke: Invoke) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        intent.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
        activity.runOnUiThread {
            try {
                startActivityForResult(invoke, intent, "safFolderResult")
            } catch (e: Exception) {
                invoke.reject("Failed to open folder picker: ${e.message}")
            }
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun safFolderResult(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) {
            val uri: Uri? = result.data?.data
            if (uri != null) {
                val takeFlags: Int = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                try {
                    activity.contentResolver.takePersistableUriPermission(uri, takeFlags)
                } catch (e: Exception) {
                    // Ignore if we can't take persistable permission
                }

                val ret = JSObject()
                ret.put("uri", uri.toString())
                
                val realPath = UriUtils.getPath(activity, uri)
                if (realPath != null) {
                    ret.put("realPath", realPath)
                }
                
                invoke.resolve(ret)
            } else {
                invoke.reject("No folder selected or URI is null")
            }
        } else {
            invoke.reject("User cancelled folder selection")
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun safFilesResult(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) {
            val clipData = result.data?.clipData
            val uri = result.data?.data
            val files = JSArray()

            fun appendFile(uri: Uri) {
                try {
                    activity.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } catch (e: Exception) {
                }

                val docFile = DocumentFile.fromSingleUri(activity, uri)
                val name = docFile?.name ?: uri.lastPathSegment ?: "selected-file"
                val obj = JSObject()
                obj.put("uri", uri.toString())
                obj.put("name", name)
                obj.put("size", docFile?.length() ?: 0)
                
                val realPath = UriUtils.getPath(activity, uri)
                if (realPath != null) {
                    obj.put("realPath", realPath)
                }
                
                files.put(obj)
            }

            if (clipData != null) {
                for (i in 0 until clipData.itemCount) {
                    appendFile(clipData.getItemAt(i).uri)
                }
            } else if (uri != null) {
                appendFile(uri)
            }

            if (files.length() > 0) {
                val ret = JSObject()
                ret.put("files", files)
                invoke.resolve(ret)
            } else {
                invoke.reject("No files selected")
            }
        } else {
            invoke.reject("User cancelled file selection")
        }
    }

    @Command
    fun enumerateTree(invoke: Invoke) {
        val treeUriStr = invoke.getArgs().getString("uri", null)
        if (treeUriStr == null) {
            invoke.reject("Missing uri")
            return
        }
        val treeUri = Uri.parse(treeUriStr)
        val docFile = androidx.documentfile.provider.DocumentFile.fromTreeUri(activity, treeUri)
        if (docFile == null) {
            invoke.reject("Invalid tree uri")
            return
        }

        val supportedExtensions = listOf("epub", "pdf", "mobi", "azw", "azw3", "txt", "fb2", "docx", "html", "htm", "md", "djvu", "cbz", "cbr", "zip")
        val results = JSArray()
        val skippedDirs = JSArray()
        val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
        var hadErrors = false

        class ChildEntry(val docId: String, val name: String, val mimeType: String?, val size: Long)

        Thread {
            try {
                // Lists children of the directory identified by parentDocId, merging two sources
                // and deduping by documentId. Returns null only if BOTH sources failed
                // (null/exception), so one bad directory can never abort the whole scan.
                fun queryChildren(parentDocId: String, nameChain: List<String>): LinkedHashMap<String, ChildEntry>? {
                    val merged = LinkedHashMap<String, ChildEntry>()

                    // PRIMARY: raw childDocuments query. A null projection is more tolerant than
                    // DocumentFile.listFiles(), which demands specific columns on many devices.
                    var primaryFailed = true
                    for (attempt in 0..1) {
                        if (attempt == 1) Thread.sleep(150) // transient SAF failures: retry once
                        try {
                            val cursor = activity.contentResolver.query(
                                DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId),
                                null, null, null, null
                            )
                            if (cursor == null) continue
                            var usable = true
                            cursor.use {
                                val idIdx = it.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
                                val nameIdx = it.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
                                val mimeIdx = it.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
                                val sizeIdx = it.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
                                if (idIdx < 0 || nameIdx < 0) {
                                    usable = false
                                    return@use
                                }
                                while (it.moveToNext()) {
                                    val docId = it.getString(idIdx) ?: continue
                                    val name = it.getString(nameIdx) ?: docId
                                    val mimeType = if (mimeIdx >= 0) it.getString(mimeIdx) else null
                                    val size = if (sizeIdx >= 0) it.getLong(sizeIdx) else 0L
                                    merged.put(docId, ChildEntry(docId, name, mimeType, size))
                                }
                            }
                            if (usable) {
                                primaryFailed = false
                                break
                            }
                        } catch (e: Exception) {
                            // transient provider failure — retried on the next loop pass
                        }
                    }

                    if (primaryFailed) {
                        // FALLBACK: rebuild a DocumentFile for this directory by walking
                        // findFile(name) down from the tree root, then listFiles() it.
                        try {
                            var dirDocFile: DocumentFile? = docFile
                            for (segment in nameChain) {
                                dirDocFile = dirDocFile?.findFile(segment)
                                if (dirDocFile == null) break
                            }
                            val children = dirDocFile?.listFiles()
                            if (children == null) return null
                            for (child in children) {
                                val childUri = child.uri
                                val docId = if (childUri != null) {
                                    try {
                                        DocumentsContract.getDocumentId(childUri)
                                    } catch (e: Exception) {
                                        null
                                    }
                                } else {
                                    null
                                }
                                val childName = child.name ?: continue
                                if (docId != null && merged.containsKey(docId)) continue
                                val key = docId ?: childName
                                merged.put(key, ChildEntry(key, childName, child.type, child.length()))
                            }
                        } catch (e: Exception) {
                            return null
                        }
                    }
                    return merged
                }

                fun traverse(parentDocId: String, displayName: String, nameChain: List<String>, depth: Int) {
                    if (depth >= 24) return // depth cap: guard against pathological trees
                    val children = queryChildren(parentDocId, nameChain)
                    if (children == null) {
                        hadErrors = true
                        skippedDirs.put(displayName)
                        return
                    }
                    for (entry in children.values) {
                        if (entry.mimeType == DocumentsContract.Document.MIME_TYPE_DIR) {
                            traverse(entry.docId, entry.name, nameChain + entry.name, depth + 1)
                        } else {
                            val ext = entry.name.substringAfterLast('.', "").lowercase()
                            if (supportedExtensions.contains(ext)) {
                                val childUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, entry.docId)
                                val obj = JSObject()
                                obj.put("uri", childUri.toString())
                                obj.put("name", entry.name)
                                obj.put("size", entry.size)

                                val realPath = UriUtils.getPath(activity, childUri)
                                if (realPath != null) {
                                    obj.put("realPath", realPath)
                                }

                                results.put(obj)
                            }
                        }
                    }
                }

                traverse(rootDocId, docFile.name ?: "root", emptyList(), 0)

                val ret = JSObject()
                ret.put("files", results)
                ret.put("skippedDirs", skippedDirs)
                ret.put("hadErrors", hadErrors)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Unknown error during enumeration")
            }
        }.start()
    }

    @Command
    fun copyDocument(invoke: Invoke) {
        val uriStr = invoke.getArgs().getString("uri", null)
        if (uriStr == null) {
            invoke.reject("Missing uri")
            return
        }
        val name = invoke.getArgs().getString("name", null)
        if (name == null) {
            invoke.reject("Missing name")
            return
        }

        Thread {
            try {
                val uri = Uri.parse(uriStr)
                val inputStream = activity.contentResolver.openInputStream(uri)
                if (inputStream == null) {
                    invoke.reject("Could not open input stream for $uriStr")
                    return@Thread
                }

                // Shiori app files directory for imported books (persistent)
                val importDir = File(activity.filesDir, "imported_books")
                if (!importDir.exists()) {
                    importDir.mkdirs()
                }

                // Strip any path separators / traversal segments from the caller-supplied name.
                val rawName = File(name.replace('\\', '/')).name.replace("\u0000", "")
                val safeName = if (rawName.isBlank() || rawName == "." || rawName == "..") {
                    "imported-file"
                } else {
                    rawName
                }
                val sourceFile = File(safeName)
                val baseName = sourceFile.nameWithoutExtension.ifBlank { "imported-file" }
                val extension = sourceFile.extension

                var destFile = File(importDir, safeName)
                var duplicateIndex = 1
                while (destFile.exists()) {
                    val candidateName = if (extension.isNotEmpty()) {
                        "$baseName ($duplicateIndex).$extension"
                    } else {
                        "$baseName ($duplicateIndex)"
                    }
                    destFile = File(importDir, candidateName)
                    duplicateIndex += 1
                }

                val importRoot = importDir.canonicalPath
                val destCanonical = destFile.canonicalPath
                if (!destCanonical.startsWith(importRoot + File.separator)) {
                    inputStream.close()
                    invoke.reject("Invalid destination filename")
                    return@Thread
                }

                inputStream.use { input ->
                    FileOutputStream(destFile).use { outputStream ->
                        val buffer = ByteArray(8192)
                        var bytesRead: Int
                        while (input.read(buffer).also { bytesRead = it } != -1) {
                            outputStream.write(buffer, 0, bytesRead)
                        }
                        outputStream.flush()
                    }
                }

                val ret = JSObject()
                ret.put("path", destFile.absolutePath)
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Unknown error copying document")
            }
        }.start()
    }

    @Command
    fun createDocument(invoke: Invoke) {
        val mimeType = invoke.getArgs().getString("mimeType", "*/*")
        val fileName = invoke.getArgs().getString("fileName", "export.zip")
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, fileName)
        }
        activity.runOnUiThread {
            startActivityForResult(invoke, intent, "safCreateDocumentResult")
        }
    }

    @app.tauri.annotation.ActivityCallback
    fun safCreateDocumentResult(invoke: Invoke, result: androidx.activity.result.ActivityResult) {
        if (result.resultCode == Activity.RESULT_OK) {
            val uri = result.data?.data
            if (uri != null) {
                try {
                    activity.contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                } catch (e: Exception) {
                }
                val ret = JSObject()
                ret.put("uri", uri.toString())
                invoke.resolve(ret)
            } else {
                invoke.reject("No location selected")
            }
        } else {
            invoke.reject("User cancelled save location selection")
        }
    }

    @Command
    fun writeDocument(invoke: Invoke) {
        val uriStr = invoke.getArgs().getString("uri", null)
        val srcPath = invoke.getArgs().getString("path", null)
        if (uriStr == null || srcPath == null) {
            invoke.reject("Missing uri or path")
            return
        }

        Thread {
            try {
                val uri = Uri.parse(uriStr)
                val srcFile = File(srcPath)
                val canonicalSrc = srcFile.canonicalPath
                val allowedRoots = listOfNotNull(
                    activity.cacheDir?.canonicalPath,
                    activity.filesDir?.canonicalPath
                )
                val isAllowed = allowedRoots.any { root ->
                    canonicalSrc == root || canonicalSrc.startsWith(root + File.separator)
                }
                if (!isAllowed) {
                    invoke.reject("Source path must reside inside app cache or files directory")
                    return@Thread
                }
                if (!srcFile.isFile) {
                    invoke.reject("Source file does not exist")
                    return@Thread
                }
                
                val outputStream = activity.contentResolver.openOutputStream(uri)
                if (outputStream == null) {
                    invoke.reject("Could not open output stream for $uriStr")
                    return@Thread
                }
                
                srcFile.inputStream().use { input ->
                    outputStream.use { output ->
                        input.copyTo(output)
                    }
                }
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Unknown error writing document")
            }
        }.start()
    }

    /**
     * Creates a NEW document inside a previously-picked tree URI (Mode B managed
     * books). Unlike [createDocument] (interactive ACTION_CREATE_DOCUMENT save
     * picker) this never shows UI — the caller already holds the tree grant.
     * Returns the created document's uri, ready for writeDocument.
     */
    @Command
    fun createFileInTree(invoke: Invoke) {
        val treeUriStr = invoke.getArgs().getString("treeUri", null)
        val fileName = invoke.getArgs().getString("fileName", null)
        val mimeType = invoke.getArgs().getString("mimeType", "*/*") ?: "*/*"
        if (treeUriStr == null || fileName == null) {
            invoke.reject("Missing treeUri or fileName")
            return
        }

        Thread {
            try {
                val tree = DocumentFile.fromTreeUri(activity, Uri.parse(treeUriStr))
                    ?: run { invoke.reject("Invalid tree uri"); return@Thread }
                if (!tree.canWrite()) {
                    invoke.reject("Tree uri is not writable")
                    return@Thread
                }
                val created = tree.createFile(mimeType, fileName)
                    ?: run { invoke.reject("Failed to create file in tree"); return@Thread }
                val ret = JSObject()
                ret.put("uri", created.uri.toString())
                invoke.resolve(ret)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Unknown error creating file in tree")
            }
        }.start()
    }

    /**
     * Deletes a document inside a previously-picked tree URI by its path
     * relative to the tree root. Idempotent: a missing document resolves as
     * success (mirrors remove_managed_book_file's "already gone" semantics).
     */
    @Command
    fun deleteFileInTree(invoke: Invoke) {
        val treeUriStr = invoke.getArgs().getString("treeUri", null)
        val relPath = invoke.getArgs().getString("relPath", null)
        if (treeUriStr == null || relPath == null) {
            invoke.reject("Missing treeUri or relPath")
            return
        }

        Thread {
            try {
                var dir = DocumentFile.fromTreeUri(activity, Uri.parse(treeUriStr))
                    ?: run { invoke.reject("Invalid tree uri"); return@Thread }
                val segments = relPath.split("/").filter { it.isNotBlank() }
                if (segments.isEmpty()) {
                    invoke.reject("Empty relPath")
                    return@Thread
                }
                for (seg in segments.dropLast(1)) {
                    dir = dir.findFile(seg)
                        ?: run { invoke.reject("Missing directory: $seg"); return@Thread }
                }
                val file = dir.findFile(segments.last())
                if (file == null) {
                    // Already gone — idempotent success.
                    invoke.resolve()
                    return@Thread
                }
                if (file.delete()) {
                    invoke.resolve()
                } else {
                    invoke.reject("Failed to delete $relPath")
                }
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Unknown error deleting file in tree")
            }
        }.start()
    }

    @Command
    fun solveCloudflare(invoke: Invoke) {
        val url = invoke.getArgs().getString("url", null) ?: "https://mangafire.to"
        activity.runOnUiThread {
            val source = Uri.parse(url)
            if (source.scheme !in listOf("https", "http") || source.host.isNullOrBlank() || source.userInfo != null) {
                invoke.reject("Invalid verification source URL")
                return@runOnUiThread
            }
            fun matchesSource(value: String): Boolean {
                val candidate = Uri.parse(value)
                return candidate.scheme == source.scheme && candidate.port == source.port &&
                    candidate.host?.removePrefix("www.")?.equals(source.host?.removePrefix("www."), true) == true &&
                    candidate.userInfo == null
            }
            val handler = android.os.Handler(android.os.Looper.getMainLooper())
            var webView: android.webkit.WebView? = null
            var dialog: android.app.AlertDialog? = null
            var done = false
            fun finish(error: String? = null) {
                if (done) return
                done = true
                handler.removeCallbacksAndMessages(null)
                val result = JSObject()
                var failure = error
                try {
                    if (error == null) {
                        val cookies = android.webkit.CookieManager.getInstance()
                        cookies.flush()
                        result.put("cookies", cookies.getCookie(url) ?: "")
                        result.put("userAgent", webView?.settings?.userAgentString ?: "")
                    }
                } catch (_: Exception) {
                    failure = "Unable to save verification session"
                } finally {
                    runCatching { webView?.stopLoading() }
                    runCatching { dialog?.dismiss() }
                    runCatching { webView?.destroy() }
                }
                if (failure == null) invoke.resolve(result) else invoke.reject(failure)
            }
            try {
                val view = android.webkit.WebView(activity)
                webView = view
                view.settings.javaScriptEnabled = true
                view.settings.domStorageEnabled = true
                val cookies = android.webkit.CookieManager.getInstance()
                cookies.setAcceptCookie(true)
                cookies.setAcceptThirdPartyCookies(view, true)
                var pageFinished = false
                var httpError = false
                var generation = 0
                view.webViewClient = object : android.webkit.WebViewClient() {
                    override fun onPageStarted(view: android.webkit.WebView, url: String, favicon: android.graphics.Bitmap?) {
                        generation++
                        pageFinished = false
                        httpError = false
                    }
                    override fun onPageFinished(view: android.webkit.WebView, url: String) {
                        pageFinished = true
                    }
                    override fun onReceivedHttpError(view: android.webkit.WebView, request: android.webkit.WebResourceRequest, response: android.webkit.WebResourceResponse) {
                        if (request.isForMainFrame) httpError = response.statusCode >= 400
                    }
                    override fun onReceivedError(view: android.webkit.WebView, request: android.webkit.WebResourceRequest, error: android.webkit.WebResourceError) {
                        if (request.isForMainFrame) finish("Verification page failed to load")
                    }
                    override fun onRenderProcessGone(view: android.webkit.WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
                        finish("Verification browser stopped")
                        return true
                    }
                }
                dialog = android.app.AlertDialog.Builder(activity)
                    .setTitle("Verify ${source.host}")
                    .setView(view)
                    .setNegativeButton("Close") { _, _ -> finish("Verification cancelled") }
                    .setOnCancelListener { finish("Verification cancelled") }
                    .create()
                dialog?.setOnDismissListener { finish("Verification cancelled") }
                dialog?.setCanceledOnTouchOutside(false)
                dialog?.show()
                dialog?.window?.setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
                view.requestFocus()
                val poll = object : Runnable {
                    override fun run() {
                        if (done) return
                        if (activity.isFinishing || activity.isDestroyed) {
                            finish("Verification closed")
                            return
                        }
                        if (pageFinished && !httpError && matchesSource(view.url ?: "")) {
                            val checkedGeneration = generation
                            view.evaluateJavascript(cloudflareReadinessScript) { value ->
                                if (!done && checkedGeneration == generation && !httpError && matchesSource(view.url ?: "")) {
                                    try {
                                        val state = org.json.JSONObject(value)
                                        if (state.optBoolean("ready") && matchesSource(state.optString("url"))) finish()
                                    } catch (_: org.json.JSONException) {
                                        // Navigation can invalidate a pending JavaScript result; retry.
                                    }
                                }
                            }
                        }
                        if (!done) handler.postDelayed(this, 1000)
                    }
                }
                handler.postDelayed({ finish("Verification timed out; please try again") }, 180000)
                handler.postDelayed(poll, 1000)
                view.loadUrl(url)
            } catch (_: Exception) {
                finish("Unable to open verification browser")
            }
        }
    }

    private val cloudflareReadinessScript = """
        (() => {
            const title = (document.title || '').trim();
            const text = (document.body?.innerText || '').trim();
            const visible = node => !!node && node.getClientRects().length > 0;
            const challenge = /^(just a moment|attention required|verify (you are|that you)|checking your browser|security verification)/i.test(title) ||
                !!document.querySelector('#challenge-form, #challenge-running, #cf-challenge-running, form[action*="/cdn-cgi/challenge-platform/"]') ||
                Array.from(document.querySelectorAll('iframe[src*="challenges.cloudflare.com"], .cf-turnstile, [name="cf-turnstile-response"]')).some(visible);
            const error = /^(about:blank|chrome-error:|data:)/i.test(location.href) ||
                /^(access denied|error(?:\s|$)|page not found|service unavailable|bad gateway|forbidden)/i.test(title);
            const status = performance.getEntriesByType('navigation')[0]?.responseStatus;
            const links = Array.from(document.querySelectorAll('a[href]')).filter(a => {
                try {
                    const target = new URL(a.href, location.href);
                    return target.origin === location.origin && /\/(manga|read|chapter|comic|webtoons?|series?|fictions?|genre|filter|search|latest|bookmark|type)(\/|\?|$)/i.test(target.pathname + target.search);
                } catch (_) { return false; }
            });
            // Require publisher navigation/content, not merely the absence of a challenge title.
            const publisher = links.length >= 2 && !!document.querySelector('main, #main-wrapper, #content, .site-content, .page-content, .reading-content, .manga_list-sbs, .manga-list, .page-item-detail, .c-tabs-item__content, .manga-item, .fic-header, .fiction-list, .fic_title');
            const library = /library genesis|libgen/i.test(title) ?
                !!document.querySelector('#tablelibgen, #searchform input[name="req"], form[action*="search.php"] input[name="req"], a[href*="ads.php?md5="], a[href*="get.php?md5="]') :
                /anna.s archive/i.test(title) && !!document.querySelector('form[action*="/search"] input[name="q"], a[href*="/md5/"]');
            return {url: location.href, ready: document.readyState === 'complete' && !!title && text.length >= 100 &&
                !challenge && !error && (!status || (status >= 200 && status < 400)) && (publisher || library)};
        })()
    """.trimIndent()

    @Command
    fun evaluateJavascript(invoke: Invoke) {
        val url = invoke.getArgs().getString("url", null)
        val js = invoke.getArgs().getString("js", null)

        if (url == null || js == null) {
            invoke.reject("Missing url or js")
            return
        }

        activity.runOnUiThread {
            val webView = android.webkit.WebView(activity)
            webView.settings.javaScriptEnabled = true
            webView.settings.domStorageEnabled = true

            val cookieManager = android.webkit.CookieManager.getInstance()
            cookieManager.setAcceptCookie(true)
            cookieManager.setAcceptThirdPartyCookies(webView, true)

            val userAgent = invoke.getArgs().getString("userAgent", null)
            if (userAgent != null) {
                webView.settings.userAgentString = userAgent
            }

            val handler = android.os.Handler(android.os.Looper.getMainLooper())
            val done = java.util.concurrent.atomic.AtomicBoolean(false)
            val challengeWarned = java.util.concurrent.atomic.AtomicBoolean(false)
            
            webView.addJavascriptInterface(object : Any() {
                @android.webkit.JavascriptInterface
                fun resolve(result: String?) {
                    if (!done.compareAndSet(false, true)) return
                    handler.removeCallbacksAndMessages(null)
                    val ret = JSObject()
                    ret.put("result", result ?: "")
                    invoke.resolve(ret)
                    activity.runOnUiThread { runCatching { webView.destroy() } }
                }
                @android.webkit.JavascriptInterface
                fun reject(error: String?) {
                    if (!done.compareAndSet(false, true)) return
                    handler.removeCallbacksAndMessages(null)
                    invoke.reject(error ?: "Unknown JS error")
                    activity.runOnUiThread { runCatching { webView.destroy() } }
                }
            }, "ShioriAndroid")

            webView.webViewClient = object : android.webkit.WebViewClient() {
                override fun onPageFinished(view: android.webkit.WebView, loadedUrl: String) {
                    if (done.get()) return
                    view.evaluateJavascript("document.title") { title ->
                        if (done.get()) return@evaluateJavascript
                        val lowerTitle = title?.lowercase() ?: ""
                        val isChallenge = lowerTitle.contains("just a moment") ||
                            lowerTitle.contains("attention required") ||
                            lowerTitle.contains("verify you are human")
                        if (title != null && !isChallenge) {
                            val wrappedJs = """
                                (async () => {
                                    try {
                                        let res = await ($js);
                                        if (typeof res !== 'string') {
                                            try { res = JSON.stringify(res); } catch(e) {}
                                        }
                                        window.ShioriAndroid.resolve(res || "");
                                    } catch(e) {
                                        window.ShioriAndroid.reject(e.toString());
                                    }
                                })();
                            """.trimIndent()
                            view.evaluateJavascript(wrappedJs, null)
                        } else if (challengeWarned.compareAndSet(false, true)) {
                            // Stuck on a Cloudflare challenge — fail fast with a
                            // clear error rather than a misleading 30s "timed out".
                            handler.postDelayed({
                                if (done.compareAndSet(false, true)) {
                                    handler.removeCallbacksAndMessages(null)
                                    invoke.reject("Cloudflare challenge did not clear on Android WebView")
                                    runCatching { webView.destroy() }
                                }
                            }, 15000)
                        }
                    }
                }
            }
            webView.loadUrl(url)

            handler.postDelayed({
                if (done.compareAndSet(false, true)) {
                    handler.removeCallbacksAndMessages(null)
                    invoke.reject("evaluateJavascript timed out on Android WebView")
                    runCatching { webView.destroy() }
                }
            }, 30000)
        }
    }

    @Command
    fun setKeepScreenOn(invoke: Invoke) {
        val enabled = invoke.getArgs().getBoolean("enabled", false)
        activity.runOnUiThread {
            try {
                if (enabled) {
                    activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                invoke.resolve(JSObject())
            } catch (e: Exception) {
                invoke.reject(e.message ?: "setKeepScreenOn failed")
            }
        }
    }

    @Command
    fun openUrl(invoke: Invoke) {
        val url = invoke.getArgs().getString("url", null)
        if (url == null) {
            invoke.reject("Missing url")
            return
        }
        try {
            if (url == "intent:#Intent;action=com.android.settings.TTS_SETTINGS;end") {
                activity.startActivity(Intent("com.android.settings.TTS_SETTINGS"))
            } else {
                val parsed = Uri.parse(url)
                val scheme = parsed.scheme?.lowercase()
                if (scheme !in listOf("http", "https", "mailto")) {
                    invoke.reject("Unsupported URL scheme")
                    return
                }
                activity.startActivity(Intent(Intent.ACTION_VIEW, parsed))
            }
            invoke.resolve(JSObject())
        } catch (e: Exception) {
            invoke.reject(e.message ?: "openUrl failed")
        }
    }
}
