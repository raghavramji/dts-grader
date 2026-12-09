<?php
/**
 * Plugin Name: DTS Grader
 * Description: Organization-scoped worksheet grading and shared gradebook for staff.
 * Version: 0.1.0
 * Requires PHP: 8.0
 */
defined('ABSPATH') || exit;

register_activation_hook(__FILE__, function () {
    $admin = get_role('administrator');
    if ($admin) { $admin->add_cap('dts_access_dashboard'); }
    add_role('dts_staff', 'DTS Staff', array('read' => true, 'dts_access_dashboard' => true));
});

function dts_grader_ready() {
    foreach (array('DTS_API_URL', 'DTS_SITE_ID', 'DTS_ORGANIZATION_ID', 'DTS_SHARED_SECRET') as $key) {
        if (!defined($key) || !constant($key)) { return false; }
    }
    return strlen(DTS_SHARED_SECRET) >= 32 && wp_parse_url(DTS_API_URL, PHP_URL_SCHEME) === 'https';
}

add_shortcode('dts_gradebook', function () {
    if (!is_user_logged_in()) { return '<p>Please log in to open the staff gradebook.</p>'; }
    if (!current_user_can('dts_access_dashboard')) { return '<p>Your account does not have gradebook access.</p>'; }
    if (!dts_grader_ready()) { return '<p>The grading service has not been configured. Contact your administrator.</p>'; }
    if (!defined('DONOTCACHEPAGE')) { define('DONOTCACHEPAGE', true); }
    nocache_headers();
    wp_enqueue_style('dts-grader', plugins_url('assets/styles.css', __FILE__), array(), '0.1.0');
    wp_enqueue_script('dts-grader', plugins_url('assets/app.js', __FILE__), array(), '0.1.0', true);
    wp_add_inline_script('dts-grader', 'window.DTS_CONFIG = ' . wp_json_encode(array(
        'base' => untrailingslashit(rest_url('dts/v1')), 'nonce' => wp_create_nonce('wp_rest'),
    )) . ';', 'before');
    return '<div id="dts-app" class="dts-app"><p class="dts-loading" role="status">Opening your workspace…</p></div>';
});

add_action('rest_api_init', function () {
    register_rest_route('dts/v1', '/(?P<route>[a-z0-9/_-]+)', array(
        'methods' => array('GET', 'POST'),
        'permission_callback' => function () { return current_user_can('dts_access_dashboard'); },
        'callback' => 'dts_grader_proxy',
    ));
});

function dts_grader_proxy(WP_REST_Request $request) {
    if (!dts_grader_ready()) { return new WP_Error('dts_config', 'Grading service is not configured.', array('status' => 503)); }
    $route = $request['route'];
    $method = $request->get_method();
    $uuid = '[a-f0-9-]{36}';
    $allowed = $method === 'GET'
        ? '~\A(?:forms(?:/' . $uuid . ')?|me|rubrics|students|gradebook|export|classes(?:/' . $uuid . '(?:/(?:report|export))?)?|submissions/' . $uuid . '(?:/file)?|scan-batches(?:/' . $uuid . '(?:/pages/' . $uuid . ')?)?)\z~'
        : '~\A(?:forms(?:/' . $uuid . '/assign)?|form-recipients/' . $uuid . '/access|classes(?:/' . $uuid . '(?:/enrollments)?)?|students(?:/' . $uuid . ')?|submissions|submissions/' . $uuid . '/(?:publish|revise|regrade|student)|imports/preview|imports/' . $uuid . '/commit|scan-batches(?:/' . $uuid . '/confirm)?)\z~';
    if (!preg_match($allowed, $route)) { return new WP_Error('dts_route', 'Unknown grading route.', array('status' => 404)); }
    $body = $method === 'GET' ? '' : $request->get_body();
    $limit = $route === 'scan-batches' ? 32 * 1024 * 1024 : 8 * 1024 * 1024;
    if (strlen($body) > $limit) { return new WP_Error('dts_size', 'Request exceeds the upload limit.', array('status' => 413)); }
    $query = array_intersect_key($request->get_query_params(), array_flip(array('search', 'module', 'status', 'page', 'class_id')));
    ksort($query);
    $target = '/v1/' . $route . (empty($query) ? '' : '?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986));
    $time = (string) time();
    $nonce = wp_generate_uuid4();
    $subject = (string) get_current_user_id();
    $signature = hash_hmac('sha256', implode("\n", array($method, $target, $time, $nonce, $subject, DTS_ORGANIZATION_ID, hash('sha256', $body))), DTS_SHARED_SECRET);
    $headers = array('Content-Type' => 'application/json', 'X-DTS-Site' => DTS_SITE_ID, 'X-DTS-Time' => $time,
        'X-DTS-Nonce' => $nonce, 'X-DTS-User' => $subject, 'X-DTS-Org' => DTS_ORGANIZATION_ID, 'X-DTS-Signature' => $signature);
    $idempotency = $request->get_header('idempotency-key');
    if ($idempotency) { $headers['Idempotency-Key'] = $idempotency; }
    $response = wp_remote_request(untrailingslashit(DTS_API_URL) . $target, array(
        'method' => $method, 'headers' => $headers, 'body' => $body, 'timeout' => 45,
        'redirection' => 0, 'sslverify' => true,
    ));
    if (is_wp_error($response)) { return new WP_Error('dts_backend', 'The grading service could not be reached.', array('status' => 502)); }
    $data = json_decode(wp_remote_retrieve_body($response), true);
    if (!is_array($data)) { return new WP_Error('dts_response', 'The grading service returned an invalid response.', array('status' => 502)); }
    $result = new WP_REST_Response($data, wp_remote_retrieve_response_code($response));
    $result->header('Cache-Control', 'private, no-store');
    return $result;
}
