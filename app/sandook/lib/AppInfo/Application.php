<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook\AppInfo;

use OCA\Sandook\FolderMoveListener;
use OCA\Sandook\Notifier;
use OCA\Sandook\ShareListener;
use OCA\Sandook\SignOutListener;
use OCP\AppFramework\App;
use OCP\AppFramework\Bootstrap\IBootContext;
use OCP\AppFramework\Bootstrap\IBootstrap;
use OCP\AppFramework\Bootstrap\IRegistrationContext;
use OCP\Files\Events\Node\BeforeNodeDeletedEvent;
use OCP\Files\Events\Node\BeforeNodeRenamedEvent;
use OCP\Share\Events\ShareCreatedEvent;
use OCP\User\Events\BeforeUserLoggedOutEvent;

class Application extends App implements IBootstrap {
	public const ID = 'sandook';
	public const COOKIE = 'immich_access_token';

	public function __construct() {
		parent::__construct(self::ID);
	}

	public function register(IRegistrationContext $context): void {
		$context->registerNotifierService(Notifier::class);
		$context->registerEventListener(ShareCreatedEvent::class, ShareListener::class);
		$context->registerEventListener(BeforeUserLoggedOutEvent::class, SignOutListener::class);
		$context->registerEventListener(BeforeNodeRenamedEvent::class, FolderMoveListener::class);
		$context->registerEventListener(BeforeNodeDeletedEvent::class, FolderMoveListener::class);
	}

	public function boot(IBootContext $context): void {
	}
}