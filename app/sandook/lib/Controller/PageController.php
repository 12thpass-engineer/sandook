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
use OCP\AppFramework\Http\JSONResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\Files\IRootFolder;
use OCP\IRequest;
use OCP\Util;

class PageController extends Controller {
	public function __construct(
		IRequest $request,
		private Bridge $bridge,
		private IRootFolder $files,
		private ?string $userId,
	) {
		parent::__construct(Application::ID, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function index(): TemplateResponse {
		Util::addScript(Application::ID, 'main');
		Util::addStyle(Application::ID, 'main');
		return new TemplateResponse(Application::ID, 'main');
	}

	/** Being signed in to Nextcloud is enough to see your photos. */
	#[NoAdminRequired]
	public function openSession(): JSONResponse {
		$answer = $this->bridge->ask('POST', '/session', ['uid' => $this->userId]);
		if (!isset($answer['token'])) {
			return new JSONResponse([], Http::STATUS_SERVICE_UNAVAILABLE);
		}
		// A DataResponse would lose the cookie.
		$response = new JSONResponse([]);
		$response->addCookie(Application::COOKIE, $answer['token'], null, 'Strict');
		return $response;
	}

	/** Each person decides for themselves whether a folder shows in their timeline. */
	#[NoAdminRequired]
	public function setTimeline(int $fileId, bool $isShown): JSONResponse {
		if ($this->files->getUserFolder($this->userId)->getFirstNodeById($fileId) === null) {
			return new JSONResponse([], Http::STATUS_NOT_FOUND);
		}
		$answer = $this->bridge->ask('PUT', '/choices', ['uid' => $this->userId, 'fileId' => $fileId, 'isShown' => $isShown]);
		return new JSONResponse([], $answer === null ? Http::STATUS_SERVICE_UNAVAILABLE : Http::STATUS_OK);
	}
}