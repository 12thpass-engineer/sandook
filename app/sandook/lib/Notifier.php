<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCA\Sandook\AppInfo\Application;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\Notification\INotification;
use OCP\Notification\INotifier;
use OCP\Notification\UnknownNotificationException;

class Notifier implements INotifier {
	public function __construct(
		private IURLGenerator $urls,
		private IUserManager $users,
	) {
	}

	public function getID(): string {
		return Application::ID;
	}

	public function getName(): string {
		return 'Shared folders';
	}

	public function prepare(INotification $notification, string $languageCode): INotification {
		if ($notification->getApp() !== Application::ID || $notification->getSubject() !== 'shared') {
			throw new UnknownNotificationException();
		}
		['by' => $by, 'folder' => $folder] = $notification->getSubjectParameters();
		$name = $this->users->getDisplayName($by) ?? $by;
		return $notification
			->setParsedSubject("$name shared the folder \"$folder\" with you")
			->setParsedMessage('You can choose to show its photos in your timeline.')
			->setIcon($this->urls->getAbsoluteURL($this->urls->imagePath('files', 'folder.svg')))
			->setLink($this->urls->linkToRouteAbsolute('files.viewcontroller.showFile', ['fileid' => $notification->getObjectId()]));
	}
}