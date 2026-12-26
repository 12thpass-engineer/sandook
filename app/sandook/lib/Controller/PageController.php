<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook\Controller;

use OCA\Sandook\AppInfo\Application;
use OCA\Sandook\Bridge;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\ContentSecurityPolicy;
use OCP\AppFramework\Http\JSONResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\IGroupManager;
use OCP\IRequest;
use OCP\Util;

class PageController extends Controller {
	private const SCRIPTS = ['parts', 'grid', 'viewer', 'map', 'streets', 'pages', 'admin', 'main'];
	private const MAP = 'https://tiles.openfreemap.org';

	public function __construct(
		IRequest $request,
		private Bridge $bridge,
		private IGroupManager $groups,
		private ?string $userId,
	) {
		parent::__construct(Application::ID, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function index(): TemplateResponse {
		foreach (self::SCRIPTS as $script) {
			Util::addScript(Application::ID, $script);
		}
		Util::addStyle(Application::ID, 'main');
		$response = new TemplateResponse(Application::ID, 'main', ['isAdmin' => $this->groups->isAdmin($this->userId)]);
		$rules = new ContentSecurityPolicy();
		$rules->addAllowedConnectDomain(self::MAP);
		$rules->addAllowedImageDomain(self::MAP);
		$rules->addAllowedImageDomain('blob:');
		$rules->addAllowedWorkerSrcDomain("'self'");
		$rules->addAllowedWorkerSrcDomain('blob:');
		$response->setContentSecurityPolicy($rules);
		return $response;
	}

	/** Being signed in to Nextcloud is enough to see your photos. */
	#[NoAdminRequired]
	public function openSession(): JSONResponse {
		$answer = $this->bridge->ask('POST', '/session', ['uid' => $this->userId]);
		if (!isset($answer['token'])) {
			return new JSONResponse([], Http::STATUS_SERVICE_UNAVAILABLE);
		}
		// Nextcloud drops cookies from a DataResponse.
		$response = new JSONResponse([]);
		$response->addCookie(Application::COOKIE, $answer['token'], null, 'Strict');
		return $response;
	}
}