<?php

declare(strict_types=1);

// SPDX-License-Identifier: AGPL-3.0-or-later

namespace OCA\Sandook;

use OCP\Http\Client\IClientService;
use OCP\IConfig;
use Psr\Log\LoggerInterface;

/** Asks the bridge, which runs on this PC and only answers programs that know its secret. */
class Bridge {
	public function __construct(
		private IClientService $clients,
		private IConfig $config,
		private LoggerInterface $logger,
	) {
	}

	/** @return array<string, mixed>|null null when the bridge refused or isn't running */
	public function ask(string $method, string $route, array $question): ?array {
		$bridge = $this->config->getSystemValue('sandook', []);
		try {
			$answer = $this->clients->newClient()->request($method, $bridge['url'] . $route, [
				'headers' => ['Authorization' => 'Bearer ' . $bridge['secret']],
				'json' => $question,
				'timeout' => 20,
				'nextcloud' => ['allow_local_address' => true],
			]);
			return json_decode((string)$answer->getBody(), true, flags: JSON_THROW_ON_ERROR);
		} catch (\Exception $error) {
			$this->logger->warning('The photo bridge did not answer ' . $route, ['exception' => $error, 'app' => 'sandook']);
			return null;
		}
	}
}