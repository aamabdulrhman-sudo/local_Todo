package sa.aaam.mydo

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.JsResult
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ProgressBar
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowInsetsControllerCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

class MainActivity : AppCompatActivity() {

  private lateinit var webView: WebView
  private lateinit var swipeRefresh: SwipeRefreshLayout
  private lateinit var progressBar: ProgressBar
  private lateinit var splashOverlay: LinearLayout
  private lateinit var offlineView: LinearLayout

  private val notifPermissionLauncher = registerForActivityResult(
    ActivityResultContracts.RequestPermission()
  ) { _ ->
    runOnUiThread {
      webView.evaluateJavascript("window.onAndroidNotificationPermission && window.onAndroidNotificationPermission();", null)
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    setContentView(R.layout.activity_main)

    NotificationHelper.ensureChannels(this)
    NotificationPollWorker.schedulePeriodic(this)

    webView = findViewById(R.id.webView)
    swipeRefresh = findViewById(R.id.swipeRefresh)
    progressBar = findViewById(R.id.progressBar)
    splashOverlay = findViewById(R.id.splashOverlay)
    offlineView = findViewById(R.id.offlineView)

    findViewById<Button>(R.id.retryButton).setOnClickListener {
      offlineView.visibility = View.GONE
      splashOverlay.visibility = View.VISIBLE
      webView.loadUrl(BuildConfig.APP_URL)
    }

    setupWebView()
    setupSwipeRefresh()
    setupBackHandler()
    requestNotificationPermissionIfNeeded()

    // مسح كاش WebView تلقائياً عند الترقية إلى إصدار جديد لضمان تحميل التصميم الأحدث
    val prefs = getSharedPreferences(NotificationPollWorker.PREFS_NAME, MODE_PRIVATE)
    if (prefs.getInt("last_app_version", 0) != BuildConfig.VERSION_CODE) {
      webView.clearCache(true)
      prefs.edit().putInt("last_app_version", BuildConfig.VERSION_CODE).apply()
    }

    if (savedInstanceState != null) {
      webView.restoreState(savedInstanceState)
    } else {
      webView.loadUrl(BuildConfig.APP_URL)
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun setupWebView() {
    val cookieManager = CookieManager.getInstance()
    cookieManager.setAcceptCookie(true)
    cookieManager.setAcceptThirdPartyCookies(webView, true)

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      cacheMode = WebSettings.LOAD_NO_CACHE
      useWideViewPort = true
      loadWithOverviewMode = true
      textZoom = 100
      setSupportZoom(false)
      builtInZoomControls = false
      displayZoomControls = false
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
      userAgentString = "$userAgentString MaktabAndroid/2.0"
    }

    webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

    webView.webChromeClient = object : WebChromeClient() {
      override fun onProgressChanged(view: WebView?, newProgress: Int) {
        if (newProgress in 1..99) {
          progressBar.visibility = View.VISIBLE
          progressBar.progress = newProgress
        } else {
          progressBar.visibility = View.GONE
          swipeRefresh.isRefreshing = false
        }
      }

      override fun onJsAlert(
        view: WebView?,
        url: String?,
        message: String?,
        result: JsResult
      ): Boolean {
        AlertDialog.Builder(this@MainActivity)
          .setTitle(R.string.app_name)
          .setMessage(message ?: "")
          .setPositiveButton("حسناً") { _, _ -> result.confirm() }
          .setOnCancelListener { result.cancel() }
          .show()
        return true
      }

      override fun onJsConfirm(
        view: WebView?,
        url: String?,
        message: String?,
        result: JsResult
      ): Boolean {
        AlertDialog.Builder(this@MainActivity)
          .setTitle(R.string.app_name)
          .setMessage(message ?: "")
          .setPositiveButton("نعم") { _, _ -> result.confirm() }
          .setNegativeButton("إلغاء") { _, _ -> result.cancel() }
          .setOnCancelListener { result.cancel() }
          .show()
        return true
      }
    }

    webView.webViewClient = object : WebViewClient() {
      override fun shouldOverrideUrlLoading(
        view: WebView?,
        request: WebResourceRequest
      ): Boolean {
        val target = request.url ?: return false
        val appHost = Uri.parse(BuildConfig.APP_URL).host
        if (target.host == appHost) {
          return false
        }
        return try {
          startActivity(Intent(Intent.ACTION_VIEW, target))
          true
        } catch (_: Exception) {
          false
        }
      }

      override fun onPageFinished(view: WebView?, url: String?) {
        super.onPageFinished(view, url)
        swipeRefresh.isRefreshing = false
        progressBar.visibility = View.GONE
        splashOverlay.visibility = View.GONE
        syncCookieCache()
      }

      override fun onReceivedError(
        view: WebView?,
        request: WebResourceRequest,
        error: WebResourceError?
      ) {
        if (request.isForMainFrame) {
          swipeRefresh.isRefreshing = false
          progressBar.visibility = View.GONE
          splashOverlay.visibility = View.GONE
          offlineView.visibility = View.VISIBLE
        }
      }
    }
  }

  private fun setupSwipeRefresh() {
    swipeRefresh.setColorSchemeColors(Color.parseColor("#4F46E5"))
    swipeRefresh.setOnRefreshListener {
      offlineView.visibility = View.GONE
      webView.reload()
    }
    swipeRefresh.setOnChildScrollUpCallback { _, _ ->
      webView.scrollY > 0
    }
  }

  private fun setupBackHandler() {
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        if (webView.canGoBack()) {
          webView.goBack()
        } else {
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
        }
      }
    })
  }

  private fun requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      if (!NotificationHelper.hasPermission(this)) {
        notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
      }
    }
  }

  private fun syncCookieCache() {
    try {
      val cm = CookieManager.getInstance()
      cm.flush()
      val cookie = cm.getCookie(BuildConfig.APP_URL)
      val prefs = getSharedPreferences(NotificationPollWorker.PREFS_NAME, MODE_PRIVATE)
      if (!cookie.isNullOrBlank()) {
        prefs.edit().putString(NotificationPollWorker.KEY_CACHED_COOKIE, cookie).apply()
      }
    } catch (_: Throwable) {
    }
  }

  override fun onPause() {
    super.onPause()
    syncCookieCache()
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    webView.saveState(outState)
  }

  override fun onDestroy() {
    webView.destroy()
    super.onDestroy()
  }

  inner class AndroidBridge {
    @JavascriptInterface
    fun isAndroidApp(): Boolean = true

    @JavascriptInterface
    fun hasNotificationPermission(): Boolean = NotificationHelper.hasPermission(this@MainActivity)

    @JavascriptInterface
    fun requestNotificationPermission() {
      runOnUiThread {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
          notifPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
          webView.evaluateJavascript("window.onAndroidNotificationPermission && window.onAndroidNotificationPermission();", null)
        }
      }
    }

    @JavascriptInterface
    fun showNotification(title: String, body: String, id: Int) {
      val notifId = if (id > 0) id else (System.currentTimeMillis() % 100000).toInt()
      // سجّل آخر معرّف حتى لا يعيد العامل الخلفي إظهار نفس الإشعار
      val prefs = getSharedPreferences(NotificationPollWorker.PREFS_NAME, MODE_PRIVATE)
      val prev = prefs.getInt(NotificationPollWorker.KEY_LAST_SEEN_ID, 0)
      if (notifId > prev) {
        prefs.edit().putInt(NotificationPollWorker.KEY_LAST_SEEN_ID, notifId).apply()
      }
      NotificationHelper.showNotification(
        context = this@MainActivity,
        id = notifId,
        title = title,
        body = body,
        isReminder = true
      )
    }

    @JavascriptInterface
    fun syncReminders(remindersJson: String) {
      ReminderScheduler.syncReminders(this@MainActivity, remindersJson)
    }

    @JavascriptInterface
    fun setThemeColor(hexColor: String) {
      runOnUiThread {
        try {
          val parsed = Color.parseColor(hexColor)
          window.statusBarColor = parsed
          val isDark = Color.red(parsed) * 0.299 + Color.green(parsed) * 0.587 + Color.blue(parsed) * 0.114 < 186
          WindowInsetsControllerCompat(window, window.decorView).isAppearanceLightStatusBars = !isDark
        } catch (_: Exception) {
        }
      }
    }

    @JavascriptInterface
    fun onAuthStateChanged(loggedIn: Boolean) {
      if (loggedIn) {
        syncCookieCache()
        NotificationPollWorker.schedulePeriodic(this@MainActivity)
        NotificationPollWorker.triggerNow(this@MainActivity)
      } else {
        ReminderScheduler.clearAll(this@MainActivity)
        getSharedPreferences(NotificationPollWorker.PREFS_NAME, MODE_PRIVATE)
          .edit()
          .remove(NotificationPollWorker.KEY_CACHED_COOKIE)
          .apply()
      }
    }
  }
}
