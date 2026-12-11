package orchescala.engine.gateway

import orchescala.engine.domain.{EngineError, EngineType}
import orchescala.engine.services.{EngineService, ProcessInstanceService}
import zio.{IO, ZIO}

private val uuidRegex =
  """^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$""".r

private[gateway] def tryServicesWithErrorCollection[S <: EngineService, A](
    operation: S => IO[EngineError, A],
    operationName: String,
    cacheGetKey: Option[String] = None,
    cacheUpdateKey: Option[A => String] = None
)(using services: Seq[S]): IO[EngineError, A] =
  val sortedServices = services.sortedFromCache(cacheGetKey)
  sortedServices match
    case Nil =>
      ZIO.logError(s"No services available for $operationName") *>
        ZIO.fail(EngineError.ProcessError("No services available"))
    case _   =>
      ZIO.logInfo(
        s"Services for $operationName: ${sortedServices.map(_.engineType).mkString(", ")}"
      ) *>
        sortedServices
          .foldLeft(ZIO.succeed((
            List.empty[EngineError],
            Option.empty[A],
            Option.empty[EngineType]
          ))): (acc, service) =>
            acc.flatMap:
              case (errors, Some(result), engineType) =>
                ZIO.succeed((errors, Some(result), engineType))
              case (errors, None, _)                  =>
                operation(service)
                  .foldZIO(
                    {
                      // no cache update: its key comes from the result (e.g. the process instance
                      // id) - a 409 has none
                      case error if isFinalAnswer(error) =>
                        val before =
                          if errors.isEmpty then ""
                          else s" (before: ${errors.map(_.errorMsg).mkString("; ")})"
                        // info, not warning: e.g. a refused second start is a business outcome
                        ZIO.logInfo(
                          s"$operationName refused by ${service.engineType} - no other engine is tried: ${error.errorMsg}$before"
                        ) *> ZIO.fail(error)
                      case error                         =>
                        ZIO.logWarning(
                          s"$operationName failed for ${service.engineType}: ${error.errorMsg}"
                        ).as((errors :+ error, None, None))
                    },
                    result => ZIO.succeed((errors, Some(result), Some(service.engineType)))
                  )
          .flatMap:
            case (_, Some(result), Some(engineType)) =>
              ZIO
                .attempt(cacheUpdateKey.foreach(f =>
                  EngineCache.updateCache(f(result), engineType)
                ))
                .zipLeft(ZIO.logDebug(
                  s"Cache updated for $operationName (${cacheUpdateKey.map(f => f(result)).getOrElse("-")}): $engineType"
                ))
                .mapError(ex =>
                  EngineError.ProcessError(s"Problem updating cache: ${ex.getMessage}")
                ).as(result)
            case (errors, _, _)                      => ZIO.fail(allServicesFailed(operationName, errors))
  end match
end tryServicesWithErrorCollection

/** An error that is the answer of the engine that has the case - no other engine is tried.
  *
  * The fall-through to the next engine is for errors that say "not on this engine" (404 of an
  * unknown id, a process not deployed there, an engine not reachable, ...). A 409 says the opposite:
  * the engine has a conflicting state, e.g. a start by message that landed in a running instance
  * («Einmalige Ausführung»). Trying the next engine would start a new instance there for a process
  * deployed on both engines - the unique execution would be lost.
  *
  * This holds for every operation, not only the starts: a 409 of a message (e.g. C8: already
  * published), a user task or a job also says the engine has it. The other engine does not know
  * the id (it answered 404, and the 409 was the result anyway) or would do it a second time.
  *
  * Only a `ServiceRequestError` carries a status: both engine clients map an HTTP 4xx to it
  * (`C7Service.withStatus`, `C8RestClient.problem`), and the 409s of the start by message are
  * created as such.
  */
private[gateway] def isFinalAnswer(error: EngineError): Boolean =
  error match
    case EngineError.ServiceRequestError(409, _) => true
    case _                                       => false

/** The error when no engine could do it.
  *
  * All of them answered with a client error (4xx): that status - the most specific one, as a 404
  * of an engine only says the id is not one of its own (e.g. 401 of C7, 404 of C8 -> 401). Else
  * (an engine not reachable, a 5xx, ...): 500 as before - every failure became a 500, so an
  * unknown id or a rejected token looked like a gateway error.
  */
private[gateway] def allServicesFailed(operationName: String, errors: Seq[EngineError]): EngineError =
  val message      = s"All services failed for $operationName: ${errors.map(_.errorMsg).mkString("; ")}"
  val clientErrors = errors.collect:
    case EngineError.ServiceRequestError(code, _) if code >= 400 && code < 500 => code
  if errors.nonEmpty && clientErrors.size == errors.size then
    EngineError.ServiceRequestError(clientErrors.find(_ != 404).getOrElse(404), message)
  else EngineError.ProcessError(message)
end allServicesFailed

extension [S <: EngineService](services: Seq[S])
  private def sortedFromCache(cacheGetKey: Option[String]): Seq[S] =
    cacheGetKey
      .map: key =>
        // check first if we have a cache entry
        val fromCachServices = services
          .map: s =>
            EngineCache.getIfPresent(key).map(_ == s.engineType) -> s

        if fromCachServices.exists(_._1.contains(true)) then
          fromCachServices
            .sortBy(!_._1.contains(true))
            .map(_._2)
        else
          val engineTypes = engineTypesForKey(key)
          services
            .sortBy: s =>
              !engineTypes.contains(s.engineType)
        end if
      .getOrElse(services)

end extension

/** The engines an id most likely comes from - without a cache entry they are tried first, the
  * others after them (in the configured order).
  *
  *   - a number: a C8 key (always a Long)
  *   - a UUID: a C7 or Operaton id (the `StrongUuidGenerator`, default of their Spring Boot starters)
  *   - anything else (e.g. a business key): no guess
  *
  * Only a guess for the order: a C7/Operaton engine with the `DbIdGenerator` has numeric ids too -
  * then C8 answers 404 first and the next engine is tried.
  */
private[gateway] def engineTypesForKey(key: String): Set[EngineType] =
  key match
    case uuidRegex()                       => Set(EngineType.C7, EngineType.Op)
    case str if str.toLongOption.isDefined => Set(EngineType.C8)
    case _                                 => Set.empty
