<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook\AppInfo;

use OC\Files\Filesystem;
use OCA\Sandook\AccountLimitListener;
use OCA\Sandook\CheckedStorage;
use OCA\Sandook\FileTypes;
use OCA\Sandook\FolderMoveListener;
use OCA\Sandook\Notifier;
use OCA\Sandook\PackListener;
use OCA\Sandook\ShareCheckListener;
use OCA\Sandook\ShareListener;
use OCA\Sandook\SignOutListener;
use OCA\Sandook\ThemeListener;
use OCP\AppFramework\App;
use OCP\AppFramework\Bootstrap\IBootContext;
use OCP\AppFramework\Bootstrap\IBootstrap;
use OCP\AppFramework\Bootstrap\IRegistrationContext;
use OCP\AppFramework\Http\Events\BeforeLoginTemplateRenderedEvent;
use OCP\AppFramework\Http\Events\BeforeTemplateRenderedEvent;
use OCP\Files\Events\BeforeZipCreatedEvent;
use OCP\Files\Events\Node\BeforeNodeDeletedEvent;
use OCP\Files\Events\Node\BeforeNodeRenamedEvent;
use OCP\Files\Storage\IStorage;
use OCP\Group\Events\BeforeUserAddedEvent;
use OCP\Share\Events\BeforeShareCreatedEvent;
use OCP\Share\Events\ShareCreatedEvent;
use OCP\User\Events\BeforeUserCreatedEvent;
use OCP\User\Events\BeforeUserLoggedOutEvent;
use OCP\Util;

class Application extends App implements IBootstrap {
	public const ID = 'sandook';
	public const COOKIE = 'immich_access_token';

	public function __construct() {
		parent::__construct(self::ID);
	}

	public function register(IRegistrationContext $context): void {
		$context->registerNotifierService(Notifier::class);
		$context->registerEventListener(BeforeTemplateRenderedEvent::class, ThemeListener::class);
		$context->registerEventListener(BeforeLoginTemplateRenderedEvent::class, ThemeListener::class);
		$context->registerEventListener(ShareCreatedEvent::class, ShareListener::class);
		$context->registerEventListener(BeforeUserLoggedOutEvent::class, SignOutListener::class);
		$context->registerEventListener(BeforeUserCreatedEvent::class, AccountLimitListener::class);
		$context->registerEventListener(BeforeUserAddedEvent::class, AccountLimitListener::class);
		$context->registerEventListener(BeforeShareCreatedEvent::class, ShareCheckListener::class);
		$context->registerEventListener(BeforeZipCreatedEvent::class, PackListener::class);
		Util::connectHook('OC_Filesystem', 'preSetup', $this, 'checkFiles');		$context->registerEventListener(BeforeNodeRenamedEvent::class, FolderMoveListener::class);
		$context->registerEventListener(BeforeNodeDeletedEvent::class, FolderMoveListener::class);
	}

	public function boot(IBootContext $context): void {
	}

	/** Puts the check of file types around everything people see under Files. */
	public function checkFiles(): void {
		Filesystem::addStorageWrapper(self::ID, function (string $mountPoint, IStorage $storage): IStorage {
			$isHome = preg_match('#^/[^/]+/$#', $mountPoint) === 1;
			if (!$isHome && !str_contains($mountPoint, '/files/')) {
				return $storage;
			}
			return new CheckedStorage(['storage' => $storage, 'types' => $this->getContainer()->get(FileTypes::class), 'inside' => $isHome ? 'files/' : '']);
		});
	}
}