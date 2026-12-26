<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		['name' => 'page#openSession', 'url' => '/session', 'verb' => 'POST'],
		['name' => 'page#setTimeline', 'url' => '/folders/{fileId}/timeline', 'verb' => 'PUT'],
	],
];