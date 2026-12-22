"""A worked example. Replace it with your own code."""


def paginate(total, page, size):
    if page < 1 or size < 1:
        raise ValueError("page and size start at 1")
    pages = -(-total // size)
    return {
        "start": (page - 1) * size,
        "pages": pages,
        "has_next": page < pages,
        "has_previous": page > 1,
    }
