<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook\Controller;

use OCA\Sandook\AppInfo\Application;
use OCA\Sandook\Bridge;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\Files\Folder;
use OCP\Files\IHomeStorage;
use OCP\Files\IRootFolder;
use OCP\Files\Node;
use OCP\IRequest;
use OCP\IUserManager;

class FolderController extends Controller {
	public function __construct(
		IRequest $request,
		private Bridge $bridge,
		private IRootFolder $files,
		private IUserManager $users,
		private ?string $userId,
	) {
		parent::__construct(Application::ID, $request);
	}

	/** The folders someone sees at the top of their files, and whether each one is in their timeline. */
	#[NoAdminRequired]
	public function index(): JSONResponse {
		$folders = array_filter($this->files->getUserFolder($this->userId)->getDirectoryListing(), fn (Node $node) => $node instanceof Folder);
		$answer = $this->bridge->ask('POST', '/folders', ['uid' => $this->userId, 'fileIds' => array_values(array_map(fn (Node $node) => $node->getId(), $folders))]);
		if ($answer === null) {
			return new JSONResponse([], Http::STATUS_SERVICE_UNAVAILABLE);
		}
		$known = array_column($answer['folders'], null, 'fileId');
		$result = [];
		foreach ($folders as $folder) {
			$about = $known[(string)$folder->getId()] ?? null;
			if (($about['photos'] ?? 0) === 0) {
				continue;
			}
			$isOwn = $folder->getStorage()->instanceOfStorage(IHomeStorage::class) && $folder->getOwner()?->getUID() === $this->userId;
			$result[] = [
				'fileId' => $folder->getId(),
				'name' => $folder->getName(),
				'photos' => $about['photos'],
				'isShown' => $about['isShown'] ?? $isOwn,
				'from' => match (true) {
					$isOwn => null,
					$folder->getMountPoint()->getMountType() === 'shared' => $this->users->getDisplayName($folder->getOwner()?->getUID() ?? '') ?? '',
					default => 'connected',
				},
			];
		}
		return new JSONResponse(['folders' => $result]);
	}

	/** Each person decides for themselves whether a folder shows in their timeline. */
	#[NoAdminRequired]
	public function setTimeline(int $fileId, bool $isShown): JSONResponse {
		if (!$this->files->getUserFolder($this->userId)->getFirstNodeById($fileId) instanceof Folder) {
			return new JSONResponse([], Http::STATUS_NOT_FOUND);
		}
		$answer = $this->bridge->ask('PUT', '/choices', ['uid' => $this->userId, 'fileId' => $fileId, 'isShown' => $isShown]);
		return new JSONResponse([], $answer === null ? Http::STATUS_SERVICE_UNAVAILABLE : Http::STATUS_OK);
	}

	/**
	 * Where photos are among someone's own files, as deleting and sharing is done there.
	 *
	 * @param list<string> $assetIds
	 */
	#[NoAdminRequired]
	public function findFiles(array $assetIds): JSONResponse {
		$answer = $this->bridge->ask('POST', '/files', ['assetIds' => $assetIds]);
		if ($answer === null) {
			return new JSONResponse([], Http::STATUS_SERVICE_UNAVAILABLE);
		}
		$home = $this->files->getUserFolder($this->userId);
		$files = [];
		foreach ($answer['files'] as ['assetId' => $assetId, 'fileId' => $fileId]) {
			$node = $home->getFirstNodeById((int)$fileId);
			if ($node !== null) {
				$files[$assetId] = ['fileId' => $node->getId(), 'path' => $home->getRelativePath($node->getPath()), 'canDelete' => $node->isDeletable(), 'canShare' => $node->isShareable()];
			}
		}
		return new JSONResponse(['files' => (object)$files]);
	}
}