<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		['name' => 'page#openSession', 'url' => '/session', 'verb' => 'POST'],
		['name' => 'folder#index', 'url' => '/folders', 'verb' => 'GET'],
		['name' => 'folder#setTimeline', 'url' => '/folders/{fileId}/timeline', 'verb' => 'PUT'],
		['name' => 'folder#findFiles', 'url' => '/files', 'verb' => 'POST'],
		['name' => 'admin#ask', 'url' => '/admin', 'verb' => 'POST'],
		['name' => 'admin#getFileTypes', 'url' => '/file-types', 'verb' => 'GET'],
		['name' => 'admin#setFileType', 'url' => '/file-types/{group}', 'verb' => 'PUT'],
	],
];