package com.mettyoung.creditcardapplication.document.internal;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;
import java.util.List;

/**
 * @param endpoint          where the application itself talks to the store (server-side S3 calls)
 * @param publicEndpoint    optional; the origin baked into pre-signed URLs handed to browsers. When blank, the
 *                          pre-signed URLs use {@code endpoint}. Lets a deployment keep its own S3 traffic internal
 *                          (e.g. http://127.0.0.1:9000) while browsers upload through the public host.
 * @param uploadUrlValidFor how long a pre-signed URL stays usable; short, because it is a bearer token
 *                          for a write to our bucket
 */
@ConfigurationProperties(prefix = "app.storage")
record StorageProperties(String endpoint, String region, String bucket, String accessKey,
                                String secretKey, Duration uploadUrlValidFor, List<String> corsAllowedOrigins,
                                String publicEndpoint) {

    String presignEndpoint() {
        return publicEndpoint == null || publicEndpoint.isBlank() ? endpoint : publicEndpoint;
    }
}
